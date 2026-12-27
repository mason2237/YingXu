"""Mix the offline YingXu UI sounds from edited Sound recordings. Python stdlib only.

Run with --check to verify the committed PCM without modifying the working tree.
The development palette stays out of the desktop payload.
"""
from array import array
from functools import lru_cache
from io import BytesIO
from pathlib import Path
import argparse
import math
import sys
import wave

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'assets/sound-palette'
TARGET = ROOT / 'frontend/assets/sounds'
RATE = 24000

# Peak level (dBFS), then layers: sample, start in ms, rate, level, length in ms.
# Each layer has an independent release. Short taps never wait for a page change.
MIXES = {
    'navigate': (-15, [('silk', 0, 1.21, .43, 211), ('pearl', 0, 1.39, .68, 141)]),
    'select':   (-15, [('tap', 0, .87, .93, 63), ('ceramic', 0, 1.50, .40, 69)]),
    'enable':   (-14, [('tap', 0, 1.08, .72, 56), ('pearl', 0, 1.5, .76, 97)]),
    'disable':  (-14, [('tap', 0, .68, .64, 75), ('wood', 0, 1.46, .83, 129)]),
    'open':     (-15, [('silk', 0, 1.46, .35, 169), ('felt', 0, 1.48, .85, 145)]),
    'close':    (-15, [('silk', 0, -1.53, .36, 165), ('wood', 4, 1.16, .92, 154)]),
    'scan':     (-13, [('latch', 0, 1.12, .54, 140), ('silk', 0, .81, .42, 316),
                       ('pearl', 69, 1.01, .79, 206)]),
    'ready':    (-12, [('bloom', 0, 1.121, .97, 372), ('tap', 75, .87, .19, 59)]),
    'enqueue':  (-13, [('latch', 0, .83, .72, 181), ('ceramic', 16, 1, .95, 204)]),
    'pause':    (-13, [('wood', 0, 1.24, .63, 147), ('tap', 35, .85, .51, 66),
                       ('pearl', 0, .82, .74, 157)]),
    'resume':   (-13, [('tap', 0, 1.03, .5, 50), ('felt', 0, 1.49, .73, 101),
                       ('ceramic', 48, 1, .84, 173)]),
    'import':   (-13, [('silk', 0, -.97, .38, 247), ('ceramic', 0, 1.5, .68, 138),
                       ('pearl', 65, 1, .83, 242)]),
    'match':    (-12, [('tap', 0, 1, .36, 59), ('glass', 0, .747, .85, 335)]),
    'preview':  (-14, [('latch', 0, 1.28, .5, 121), ('felt', 0, 1, .87, 251)]),
    'save':     (-12, [('tap', 0, .76, .64, 78), ('ceramic', 0, 1.12, .92, 276)]),
    'undo':     (-13, [('silk', 0, -1.02, .41, 246), ('bloom', 0, 1, .76, 99),
                       ('ceramic', 71, 1, .86, 231)]),
    'confirm':  (-11, [('ceramic', 0, 1.124, .83, 196), ('bloom', 91, 1, .87, 343)]),
    'review':   (-11, [('pearl', 0, 1, .78, 190), ('pearl', 131, 1, .89, 283)]),
    'finish':   (-10, [('bloom', 0, 1, .71, 451), ('glass', 3, 1, .78, 452),
                       ('ceramic', 176, 1.496, .37, 313)]),
    'error':    (-10, [('ceramic', 0, 1.123, .76, 169), ('felt', 106, 1.5, .9, 344),
                       ('wood', 106, 1.08, .24, 201)]),
}


# Soft, close and dry. A felt contact and the short tail of a wood block
# distinguish an everyday selection from a deliberate two-tap confirmation.
WOOD = {
    'navigate': (-18, [('wood', 0, 1.38, .79, 94), ('silk', 0, 1.42, .28, 116)]),
    'select':   (-17, [('wood', 0, 1.70, .8, 69), ('tap', 0, .79, .53, 52)]),
    'enable':   (-16, [('latch', 0, 1.33, .64, 72), ('wood', 19, 1.49, .84, 96)]),
    'disable':  (-16, [('tap', 0, .72, .62, 72), ('wood', 12, .88, .97, 108)]),
    'open':     (-17, [('wood', 0, 1.21, .68, 98), ('felt', 4, 1.12, .87, 166)]),
    'close':    (-17, [('silk', 0, -1.71, .45, 129), ('wood', 21, .87, .91, 125)]),
    'scan':     (-15, [('wood', 0, .91, .85, 107), ('latch', 49, 1.02, .67, 107),
                       ('felt', 74, 1.26, .79, 155)]),
    'ready':    (-14, [('wood', 0, .99, .76, 112), ('felt', 50, 1.42, .98, 246),
                       ('ceramic', 49, .87, .28, 174)]),
    'enqueue':  (-15, [('tap', 0, .76, .58, 71), ('wood', 38, .98, .83, 139)]),
    'pause':    (-15, [('latch', 0, .8, .51, 99), ('wood', 26, .75, .95, 155)]),
    'resume':   (-15, [('wood', 0, 1.13, .76, 102), ('wood', 56, 1.50, .83, 123)]),
    'import':   (-15, [('silk', 0, -1.31, .39, 189), ('tap', 0, .88, .37, 66),
                       ('wood', 66, 1.15, .93, 167)]),
    'match':    (-14, [('wood', 0, 1.37, .86, 98), ('felt', 31, 1.57, .84, 218)]),
    'preview':  (-16, [('tap', 0, .93, .49, 66), ('felt', 7, .91, .86, 211)]),
    'save':     (-14, [('latch', 0, .97, .69, 125), ('wood', 28, 1.1, .82, 187),
                       ('felt', 30, 1.19, .47, 196)]),
    'undo':     (-15, [('silk', 0, -.98, .37, 242), ('wood', 0, 1.54, .81, 106),
                       ('wood', 65, .92, .83, 162)]),
    'confirm':  (-13, [('wood', 0, 1.08, .88, 134), ('felt', 100, 1.27, .98, 286)]),
    'review':   (-12, [('wood', 0, .99, .81, 154), ('wood', 153, .99, .82, 197),
                       ('felt', 152, .96, .49, 234)]),
    'finish':   (-12, [('wood', 0, .96, .84, 158), ('felt', 0, 1.05, .84, 347),
                       ('wood', 100, 1.51, .6, 132), ('bloom', 97, .94, .44, 315)]),
    'error':    (-11, [('latch', 0, .78, .83, 129), ('wood', 0, 1.04, .66, 120),
                       ('wood', 107, .68, 1, 243), ('felt', 110, .88, .42, 236)]),
}

# Translucent attacks, soft reversed air and longer ringing tails. Match the
# peak budget of the default set without turning every button into a chime.
CRYSTAL = {
    'navigate': (-17, [('silk', 0, 1.48, .33, 170), ('glass', 0, 1.54, .72, 164)]),
    'select':   (-16, [('pearl', 0, 1.65, .84, 96), ('tap', 0, 1.24, .28, 46)]),
    'enable':   (-15, [('pearl', 0, 1.11, .71, 128), ('glass', 35, 1.54, .7, 163)]),
    'disable':  (-15, [('ceramic', 0, 1.48, .6, 129), ('glass', 33, .97, .7, 160)]),
    'open':     (-16, [('silk', 0, -1.33, .39, 192), ('pearl', 11, 1.26, .78, 192)]),
    'close':    (-16, [('glass', 0, .82, .8, 196), ('silk', 0, 1.2, .34, 206)]),
    'scan':     (-14, [('silk', 0, .79, .36, 328), ('glass', 4, .88, .55, 237),
                       ('pearl', 84, 1.29, .84, 246)]),
    'ready':    (-13, [('glass', 0, 1.14, .87, 367), ('pearl', 86, 1.35, .51, 251)]),
    'enqueue':  (-14, [('ceramic', 0, 1.29, .78, 172), ('glass', 55, .94, .87, 257)]),
    'pause':    (-14, [('pearl', 0, 1.36, .91, 122), ('ceramic', 57, .92, .81, 159)]),
    'resume':   (-14, [('pearl', 0, .94, .87, 162), ('pearl', 66, 1.4, .76, 236)]),
    'import':   (-14, [('silk', 0, -1.09, .48, 227), ('ceramic', 24, 1.12, .66, 171),
                       ('glass', 103, 1.26, .92, 318)]),
    'match':    (-13, [('pearl', 0, 1.28, .57, 249), ('bloom', 15, 1.12, .88, 345)]),
    'preview':  (-15, [('silk', 0, 1.1, .37, 221), ('ceramic', 0, 1.23, .87, 258)]),
    'save':     (-13, [('glass', 0, 1, .9, 402), ('pearl', 54, 1.46, .54, 218)]),
    'undo':     (-14, [('pearl', 0, 1.5, .74, 139), ('silk', 7, -.88, .43, 286),
                       ('glass', 96, .84, .77, 289)]),
    'confirm':  (-12, [('glass', 0, .89, .77, 241), ('pearl', 110, 1.18, .89, 307)]),
    'review':   (-12, [('glass', 0, 1.06, .76, 222), ('glass', 170, 1.06, .85, 319)]),
    'finish':   (-11, [('glass', 0, .86, .85, 488), ('pearl', 103, 1.2, .58, 294),
                       ('bloom', 155, 1.23, .69, 371), ('silk', 0, -.73, .15, 338)]),
    'error':    (-11, [('glass', 0, 1.08, .87, 181), ('ceramic', 119, .82, .82, 316),
                       ('felt', 127, .97, .41, 295)]),
}
PACKS = {'classic': MIXES, 'wood': WOOD, 'crystal': CRYSTAL}


@lru_cache(maxsize=None)
def sample(name):
    with wave.open(str(SOURCE / (name + '.wav')), 'rb') as src:
        if src.getparams()[:3] != (1, 2, RATE * 2):
            raise ValueError(f'Expected 48 kHz mono PCM16 for {name}')
        data = array('h', src.readframes(src.getnframes()))
    if sys.byteorder != 'little':
        data.byteswap()
    return data


def mix(peak_db, layers):
    size = RATE // 1000
    frames = [0.] * (max(delay + ms for _, delay, _, _, ms in layers) * size)
    for name, delay, speed, level, ms in layers:
        data = sample(name)
        if speed < 0:
            data = data[::-1]
        step = abs(speed) * 2
        length = min(ms * size, int((len(data)-1) / step))
        release = min(106 * size, int(length * .49))
        for j in range(length):
            left = int(j * step)
            frac = j * step - left
            value = data[left] * (1-frac) + data[left+1] * frac
            envelope = min(1, j / (size * 1.4), (length-j-1) / release)
            frames[j + delay * size] += value * level * math.sin(envelope * math.pi / 2) ** 2
    gain = 32767 * 10 ** (peak_db / 20) / max(map(abs, frames))
    pcm = array('h', (round(value * gain) for value in frames))
    if sys.byteorder != 'little':
        pcm.byteswap()
    buf = BytesIO()
    with wave.open(buf, 'wb') as dst:
        dst.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        dst.writeframes(pcm.tobytes())
    return buf.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    unique = set()
    for pack, recipes in PACKS.items():
        if recipes.keys() != MIXES.keys():
            raise SystemExit(f'Incomplete sound pack: {pack}')
        folder = TARGET if pack == 'classic' else TARGET / pack
        if not args.check:
            folder.mkdir(parents=True, exist_ok=True)
        for cue, recipe in recipes.items():
            path = folder / f'{cue}.wav'
            data = mix(*recipe)
            if data in unique:
                raise SystemExit(f'Duplicate mix: {pack}/{cue}')
            unique.add(data)
            if args.check:
                if path.read_bytes() != data:
                    raise SystemExit(f'PCM differs from mix: {pack}/{cue}')
            else:
                path.write_bytes(data)
    print(f'{len(PACKS)} packs / {len(unique)} sound effects, {RATE} Hz mono PCM16')


if __name__ == '__main__':
    main()
