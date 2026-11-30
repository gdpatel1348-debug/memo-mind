from hashlib import sha256
from os import environ
from pathlib import Path
import tarfile
from urllib.request import urlopen
from faster_whisper import WhisperModel

root = Path(environ.get("MEMOMIND_MODELS_DIR", ".local"))
root.mkdir(parents=True, exist_ok=True)
release = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"

def download(path, url, digest):
    if path.exists() and sha256(path.read_bytes()).hexdigest() == digest:
        return
    with urlopen(release + url, timeout=90) as response:
        content = response.read(32 * 1024 * 1024 + 1)
    if sha256(content).hexdigest() != digest:
        raise ValueError("Speech model checksum did not match.")
    candidate = path.with_suffix(path.suffix + ".part")
    candidate.write_bytes(content)
    candidate.replace(path)

download(root/"speaker.onnx",
         "speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx",
         "98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5")
archive = root/"segmentation.tar.bz2"
download(archive, "speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
         "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488")
with tarfile.open(archive, "r:bz2") as tar:
    member = next(m for m in tar if m.isfile() and m.name.endswith("/model.onnx"))
    (root/"segmentation.onnx").write_bytes(tar.extractfile(member).read())
WhisperModel("base", device="cpu", compute_type="int8")
(root/"asr.ready").touch()
print("Local English transcription and speaker recognition are ready.")

WhisperModel("small", device="cpu", compute_type="int8")
(root/"asr-small.ready").touch()
