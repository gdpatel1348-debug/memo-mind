
from dataclasses import dataclass


@dataclass
class Window:
    start: float
    end: float
    speakers: tuple


def speech_windows(duration, turns, max_seconds=24, merge_short=True):
    """Partition the recording without discarding audio missed by diarization."""
    spans = [(max(0.0, a), min(duration, b), speaker)
             for a, b, speaker in turns if min(duration, b) > max(0.0, a)]
    edges = sorted({0.0, duration, *(x for a, b, _ in spans for x in (a, b))})
    windows = []
    for start, end in zip(edges, edges[1:]):
        middle = (start + end) / 2
        speakers = tuple(sorted({s for a, b, s in spans if a <= middle < b}))
        if windows and windows[-1].speakers == speakers:
            windows[-1].end = end
        else:
            windows.append(Window(start, end, speakers))

    # Short mislabeled boundaries make poor independent language-decoding units.
    # Keep their audio and clear attribution if another speaker was present.
    combined = []
    for window in windows:
        if merge_short and combined and window.end - window.start < .7:
            last = combined[-1]
            last.end = window.end
            last.speakers = tuple(sorted(set(last.speakers) | set(window.speakers)))
        elif merge_short and combined and combined[-1].end - combined[-1].start < .7:
            last = combined[-1]
            last.end = window.end
            last.speakers = tuple(sorted(set(last.speakers) | set(window.speakers)))
        else:
            combined.append(window)

    result = []
    for window in combined:
        start = window.start
        while window.end - start > max_seconds:
            result.append(Window(start, start + max_seconds, window.speakers))
            start += max_seconds
        result.append(Window(start, window.end, window.speakers))
    return result
