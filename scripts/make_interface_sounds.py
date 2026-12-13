"""Build the three original YingXu interface sounds, without third-party samples."""
import math
from pathlib import Path
import struct
import wave

ROOT = Path(__file__).resolve().parents[1] / "frontend/assets/sounds"
RATE = 44100
# Time, length, frequency and relative level for each soft bell.
SCORES = {
    "confirm": [(0, .125, 587.33, .85), (.064, .105, 783.99, .65)],
    "finish": [(0, .145, 523.25, .79), (.064, .155, 659.25, .77), (.128, .159, 987.77, .57)],
    "error": [(0, .124, 493.88, .96), (.091, .149, 329.63, 1)],
}


def render(name, notes):
    samples = [0.0] * (1 + round(max(t + length for t, length, *_ in notes) * RATE))
    for t, length, freq, level in notes:
        for i in range(round(length * RATE)):
            s = i / RATE
            attack = min(1, s / .009)
            release = max(0, 1 - s / length)
            envelope = math.sin(attack * math.pi / 2) ** 2 * release ** 2
            phase = math.tau * freq * s
            tone = math.sin(phase) + .12 * math.sin(2 * phase) + .035 * math.sin(3 * phase)
            samples[round(t * RATE) + i] += envelope * tone * level
    scale = 8500 / max(map(abs, samples))
    with wave.open(str(ROOT / (name + ".wav")), "wb") as output:
        output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        output.writeframes(b"".join(struct.pack("<h", round(x * scale)) for x in samples))


if __name__ == "__main__":
    ROOT.mkdir(parents=True, exist_ok=True)
    for cue, score in SCORES.items():
        render(cue, score)
