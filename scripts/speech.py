import json
import math
import sys
from speech_windows import speech_windows
from pathlib import Path

import numpy as np
from speech_model import LocalWhisper, english_task, language_for
from speaker_match import AdviserProfile, diarize, embed, extractor, roles_for_segments, suggest_groups, unit
from faster_whisper.vad import get_speech_timestamps, VadOptions
import av

mode, model_path, whisper_model, *files = sys.argv[1:]
rate = 16000

def audio(path, seconds):
    chunks = []
    count = 0
    resampler = av.AudioResampler(format="fltp", layout="mono", rate=rate)
    with av.open(path) as container:
        if not container.streams.audio:
            raise ValueError("File has no audio")
        for decoded in container.decode(audio=0):
            for frame in resampler.resample(decoded):
                count += frame.samples
                if count > seconds * rate:
                    raise ValueError("Audio length is outside the supported range")
                chunks.append(frame.to_ndarray()[0])
        for frame in resampler.resample(None):
            count += frame.samples
            if count > seconds * rate:
                raise ValueError("Audio length is outside the supported range")
            chunks.append(frame.to_ndarray()[0])
    if count < rate:
        raise ValueError("Audio length is outside the supported range")
    return np.concatenate(chunks)

def load_voice():
    profile_path = Path("profile.json")
    if not profile_path.is_file() or not Path(model_path).is_file():
        return None, None
    try:
        return extractor(model_path), AdviserProfile(json.loads(profile_path.read_text()))
    except (KeyError, TypeError, ValueError):
        return None, None


def aligned_rows(segment, start, end, voice_windows, labels):
    """Split timed English words at a supported change of speaker."""
    words = [(word.word, round((start + max(0, word.start)) * 1000),
              round(min(end, start + word.end) * 1000)) for word in segment.words or []]
    original = [(segment.text.strip(), round((start + max(0, segment.start)) * 1000),
                 round(min(end, start + segment.end) * 1000), None)]
    if not words or not labels or any(b <= a for _, a, b in words):
        return original
    roles = roles_for_segments([(a, b) for _, a, b in words], voice_windows, labels)
    if not {"adviser", "client"}.issubset(roles):
        return original
    grouped = []
    for (word, a, b), role in zip(words, roles):
        if grouped and grouped[-1][3] == role:
            previous, first, _, _ = grouped[-1]
            grouped[-1] = (previous + word, first, b, role)
        else:
            grouped.append((word, a, b, role))
    return [(wording.strip(), a, b, role) for wording, a, b, role in grouped]


if mode == "enroll":
    engine = extractor(model_path, threads=2)
    samples = [audio(file, 20) for file in files]
    if not all(len(s) >= rate*2 and np.sqrt(np.mean(s*s)) > .004 for s in samples):
        raise ValueError("Each sample needs two seconds of clear voice")
    vectors = [embed(engine, s) for s in samples]
    center = unit(np.mean(vectors, axis=0))
    if min(float(v @ center) for v in vectors) < .55:
        raise ValueError("Voice samples were inconsistent")
    print(json.dumps({"model": "campplus-en", "vectors": [v.tolist() for v in vectors]}))
elif mode in ("transcribe", "recognize"):
    clip = audio(files[0], 21*60)
    engine, profile = load_voice()
    hints_path = Path("languages.json")
    hints = json.loads(hints_path.read_text()) if hints_path.is_file() else []
    turns = diarize(clip, model_path) if profile or hints != ["en"] else []
    voice_windows = speech_windows(len(clip)/rate, turns, merge_short=False)
    labels = suggest_groups(clip, voice_windows, engine, profile)

    if mode == "recognize":
        timings = json.loads(Path("timings.json").read_text())
        print(json.dumps({"roles": roles_for_segments(timings, voice_windows, labels)}))
        sys.exit(0)

    model = LocalWhisper(whisper_model, device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True)
    duration = len(clip) / rate
    # Boost detection only. Preserve original audio and time offsets.
    activity = get_speech_timestamps(np.clip(clip*3,-1,1), VadOptions(
        threshold=.30, min_speech_duration_ms=120, min_silence_duration_ms=750, speech_pad_ms=250))
    spans = [(a["start"]/rate,a["end"]/rate) for a in activity]
    # Let Whisper hear the whole English phrase through speaker boundaries.
    # Assign labels to the resulting timed text separately.
    timing_turns = turns if hints != ["en"] else []
    windows = speech_windows(duration, timing_turns)
    rows = []
    for window in windows:
        start, end = window.start, window.end
        detected = [(max(start,a),min(end,b)) for a,b in spans if min(end,b)-max(start,a)>.09]
        if not detected and not window.speakers:
            continue
        if detected:
            start, end = detected[0][0], detected[-1][1]
        original = clip[round(start*rate):round(end*rate)]
        if not len(original):
            continue
        # Keep quiet speakers. Only skip windows with near-zero digital signal.
        loudness = float(np.percentile(np.abs(original), 93))
        if loudness < .00025:
            continue
        decoded = np.clip(original * min(4, max(1, .09 / loudness)), -1, 1)
        language = language_for(model, decoded, hints)
        task = english_task(language, hints)
        segments, _ = model.transcribe(
            decoded, language=language, task=task, beam_size=3,
            temperature=0.0, word_timestamps=task == "transcribe",
            condition_on_previous_text=False, vad_filter=False,
            no_speech_threshold=.65, log_prob_threshold=-1.1,
            hallucination_silence_threshold=None)
        turns_found = False
        for segment in segments:
            text = segment.text.strip()
            if not text or segment.compression_ratio > 2.4:
                continue
            for wording, start_ms, end_ms, role in aligned_rows(segment, start, end, voice_windows, labels):
                if not wording or end_ms <= start_ms:
                    continue
                turns_found = True
                rows.append({"role": role, "text": wording, "start": start_ms, "end": end_ms, "review": False})
        # Surface missed speech where the independent speaker detector saw activity.
        if not turns_found and (window.speakers or detected) and end-start >= .8:
            rows.append({"role": "unconfirmed", "text": "", "start": round(start*1000),
                         "end": round(end*1000), "review": False, "needsText": True})
    roles = roles_for_segments([(row["start"], row["end"]) for row in rows], voice_windows, labels)
    for row, role in zip(rows, roles):
        if row["role"] is None:
            row["role"] = role
    print(json.dumps({"segments":rows,"spans":[[round(a*1000),round(b*1000)] for a,b in spans]},ensure_ascii=True))
else:
    raise ValueError("Unknown local speech operation")
