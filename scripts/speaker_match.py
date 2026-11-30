
"""Local speaker suggestions shared by enrollment, captions, and review."""
from pathlib import Path

import numpy as np

RATE = 16000


def unit(vector):
    array = np.asarray(vector, dtype=np.float32)
    length = np.linalg.norm(array)
    if not np.isfinite(length) or length <= 0:
        raise ValueError("Unusable embedding")
    return array / length


def extractor(path, threads=1):
    import sherpa_onnx
    return sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(
        model=str(path), num_threads=threads, provider="cpu"))


def embed(engine, clip):
    if len(clip) < RATE * .85:
        raise ValueError("Too little audio for voice extraction")
    stream = engine.create_stream()
    stream.accept_waveform(RATE, clip.tolist())
    stream.input_finished()
    if not engine.is_ready(stream):
        raise ValueError("Too little audio for voice extraction")
    return unit(engine.compute(stream))


class AdviserProfile:
    def __init__(self, saved):
        if saved.get("model") != "campplus-en":
            raise ValueError("Unsupported voice profile")
        self.samples = np.stack([unit(v) for v in saved["vectors"]])
        if len(self.samples) < 3:
            raise ValueError("Voice profile needs separate enrollment samples")
        self.center = unit(np.mean(self.samples, axis=0))
        # Cross-check how each enrolment sample matches the other prompts.
        agreement = [float(v @ unit(self.samples.sum(axis=0)-v)) for v in self.samples]
        self.minimum = float(np.clip(np.median(agreement)-.21,.58,.73))

    def scores(self, vector):
        neighbors = np.sort(self.samples @ vector)
        return float(self.center @ vector), float(np.mean(neighbors[-2:]))

    def matches(self, vector, extra=0.0):
        center, examples = self.scores(vector)
        return center >= self.minimum+extra and examples >= self.minimum-.07+extra


def diarize(clip, model_path):
    segmentation = Path(model_path).with_name("segmentation.onnx")
    if not segmentation.is_file() or not Path(model_path).is_file() or len(clip) < 2 * RATE:
        return []
    import sherpa_onnx
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(segmentation)),
            num_threads=2),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(model_path), num_threads=2),
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=.55),
        min_duration_on=.40, min_duration_off=.28)
    processor = sherpa_onnx.OfflineSpeakerDiarization(config)
    return [(s.start, s.end, s.speaker) for s in processor.process(clip.tolist()).sort_by_start_time()]


def suggest_groups(clip, windows, engine, profile):
    if profile is None or engine is None:
        return {}
    fragments = {}
    for window in windows:
        if len(window.speakers) == 1 and window.end-window.start >= .85:
            pieces = fragments.setdefault(window.speakers[0], [])
            pieces.append(clip[round(window.start*RATE):round(window.end*RATE)][:RATE*5])
    matches = {}
    scores = {}
    for speaker, pieces in fragments.items():
        pieces = sorted(pieces, key=len, reverse=True)[:12]
        pooled = np.concatenate(pieces)
        if len(pooled) < RATE*1.8:
            continue
        try:
            vector = embed(engine, pooled)
            scores[speaker] = profile.scores(vector)
            if profile.matches(vector):
                matches[speaker] = scores[speaker][0]
        except ValueError:
            continue
    if not matches:
        return {}
    strongest = sorted(matches, key=matches.get, reverse=True)
    adviser = strongest[0]
    if len(strongest)>1 and matches[adviser]-matches[strongest[1]]<.12:
        return {}
    labels = {adviser:"adviser"}
    if len(fragments)==2 and len(scores)==2:
        other = next(speaker for speaker in scores if speaker!=adviser)
        center, samples = scores[other]
        # A verified adviser anchor and a clear margin identify the other
        # cluster in a two-person meeting, even when recording channels differ.
        if center < profile.minimum-.09 and samples < profile.minimum-.06 and scores[adviser][0]-center >= .20:
            labels[other] = "client"
    return labels


def roles_for_segments(timings, windows, labels):
    """Use the matching voice's exclusive speaking time, never a shared interval."""
    roles = []
    for start_ms, end_ms in timings:
        scores = {}
        overlap = 0
        if start_ms is None or end_ms is None or end_ms <= start_ms:
            roles.append("unconfirmed")
            continue
        start, end = start_ms/1000, end_ms/1000
        for window in windows:
            if window.start >= end:
                break
            duration = min(end,window.end)-max(start,window.start)
            if duration <= 0:
                continue
            if len(window.speakers)>1:
                overlap += duration
            elif window.speakers:
                speaker = window.speakers[0]
                scores[speaker] = scores.get(speaker,0)+duration
        if not scores or overlap > min(.18,(end-start)*.22):
            roles.append("unconfirmed")
            continue
        speaker = max(scores,key=scores.get)
        coverage = scores[speaker]
        if coverage < (end-start)*.45 or coverage < sum(scores.values())*.80:
            roles.append("unconfirmed")
            continue
        roles.append(labels.get(speaker,"unconfirmed"))
    return roles
