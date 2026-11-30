
"""Persistent local ASR for short, contiguous microphone windows."""
import base64
import json
from pathlib import Path
import sys

from speech_model import LocalWhisper, english_task, language_for
from speaker_match import AdviserProfile, embed, extractor
from faster_whisper.vad import VadOptions, get_speech_timestamps
import numpy as np

RATE = 16000
_, model_name, voice_path = sys.argv
model = LocalWhisper(model_name, device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True)
voice = extractor(voice_path) if Path(voice_path).is_file() else None
print(json.dumps({"ready": True}), flush=True)


def label_speaker(part, profile):
    if voice is None or profile is None:
        return "unconfirmed"
    try:
        vector = embed(voice, part)
        return "adviser" if profile.matches(vector, .04 if len(part)<RATE*1.5 else .015) else "unconfirmed"
    except ValueError:
        return "unconfirmed"


def transcribe(request):
    data = np.frombuffer(base64.b64decode(request["audio"], validate=True), dtype="<i2").astype(np.float32) / 32768
    if not len(data) or len(data) > RATE * 12:
        raise ValueError("Invalid window size")
    loudness = float(np.percentile(np.abs(data), 95))
    if loudness < .00025:
        return [], []
    scaled = np.clip(data * min(5, max(1, .09 / loudness)), -1, 1)
    regions = get_speech_timestamps(scaled, VadOptions(threshold=.30, min_speech_duration_ms=110,
        min_silence_duration_ms=650, speech_pad_ms=240))
    if not regions:
        return [], []
    # Keep natural short pauses and use one batched speech pass per update.
    start, end = regions[0]["start"], regions[-1]["end"]
    hints = request["languages"]
    language = language_for(model, scaled[start:end], hints)
    segments, _ = model.transcribe(scaled[start:end], task=english_task(language, hints), language=language,
        beam_size=1, temperature=0.0, condition_on_previous_text=False,
        no_speech_threshold=.55, log_prob_threshold=-1, max_new_tokens=120)
    try:
        profile = AdviserProfile(request["profile"]) if request.get("profile") else None
    except (KeyError, TypeError, ValueError):
        profile = None
    rows = []
    for segment in segments:
        text = segment.text.strip()
        a = start + round(segment.start*RATE)
        b = min(end, start + round(segment.end*RATE))
        if text and b > a and segment.compression_ratio <= 2.4:
            rows.append({"text": text, "start": round(a*1000/RATE), "end": round(b*1000/RATE),
                         "role": label_speaker(data[a:b], profile)})
    if not rows and end-start > RATE*.6:
        rows.append({"text":"","start":round(start*1000/RATE),"end":round(end*1000/RATE),
                     "role":"unconfirmed","needsText":True})
    return rows, [[round(r["start"]*1000/RATE),round(r["end"]*1000/RATE)] for r in regions]


for line in sys.stdin:
    try:
        request = json.loads(line)
        rows, spans = transcribe(request)
        print(json.dumps({"segments": rows, "spans": spans}, ensure_ascii=True), flush=True)
    except Exception:
        print(json.dumps({"error": "Could not transcribe this microphone window."}), flush=True)
