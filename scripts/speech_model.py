
import numpy as np
from faster_whisper import WhisperModel


class LocalWhisper(WhisperModel):
    """Reuse the encoded window for language detection and decoding."""
    last_features = None
    last_encoding = None

    def encode(self, features):
        if self.last_features is not None and np.array_equal(self.last_features, features):
            return self.last_encoding
        encoded = super().encode(features)
        self.last_features = features.copy()
        self.last_encoding = encoded
        return encoded


def language_for(model, audio, hints):
    if len(hints) == 1:
        return hints[0]
    if hints:
        best, probability, distribution = model.detect_language(audio=audio)
        if best in hints or probability >= .82:
            return best
        candidate = max(((code, score) for code, score in distribution if code in hints),
                        key=lambda pair: pair[1], default=None)
        if candidate and candidate[1] >= .13:
            return candidate[0]
    return None
