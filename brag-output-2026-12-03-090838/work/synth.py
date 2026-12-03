# Music + SFX for the ConsultaPsi novidades video, one grid: 96 BPM, F major, from frame 0.
import numpy as np
from scipy.signal import butter, sosfilt, fftconvolve
from scipy.io import wavfile
import sys

SR = 48000
BPM = 96
B = 60 / BPM
DUR = 50 * 60 / 96
N = int(DUR * SR)
rng = np.random.default_rng(7)

def hz(m): return 440 * 2 ** ((m - 69) / 12)
def lp(x, f, o=2): return sosfilt(butter(o, f, 'low', fs=SR, output='sos'), x)
def hp(x, f, o=2): return sosfilt(butter(o, f, 'high', fs=SR, output='sos'), x)
def bp(x, lo, hi, o=2): return sosfilt(butter(o, [lo, hi], 'band', fs=SR, output='sos'), x)

def add(buf, sig, t):
    i = int(round(t * SR))
    if i >= len(buf): return
    sig = sig[: len(buf) - i]
    buf[i:i + len(sig)] += sig

def env(n, a, d, s=0.0, r=None):
    t = np.arange(n) / SR
    e = np.minimum(t / max(a, 1e-4), 1.0)
    e *= s + (1 - s) * np.exp(-np.maximum(t - a, 0) / d)
    return e

# chords: Fmaj7, Am7, Bbmaj7, C — one bar (4 beats) each
CH = [[53, 57, 60, 64], [57, 60, 64, 67], [58, 62, 65, 69], [60, 64, 67, 69]]
ROOT = [41, 45, 46, 48]
def chord_at(beat): return int(beat // 4) % 4

pad = np.zeros(N); keys = np.zeros(N); bass = np.zeros(N); drums = np.zeros(N); sfx = np.zeros(N)
END_BEAT = 44  # music plays through the outro start, then rings out

# Scene grid (beats): hook 0, planos 6, cadastro 14, assinatura 20, whatsapp 30, recibos 38, outro 44, end 50
for bar in range(0, 12):
    t0 = bar * 4 * B
    n = int((4 * B + 1.2) * SR); tt = np.arange(n) / SR
    sig = np.zeros(n)
    for m in CH[bar % 4]:
        for det in (-0.08, 0.08):
            f = hz(m) * 2 ** (det / 12); ph = rng.random()
            sig += 2 * ((tt * f + ph) % 1) - 1
    sig = lp(sig, 1400 if bar >= 1 else 900)
    e = np.minimum(tt / 0.5, 1) * np.clip((4 * B + 1.2 - tt) / 1.2, 0, 1)
    add(pad, sig * e * 0.035, t0)

pattern = [0, 2, 1, 3, 2, 1, 3, 2]
for k in range(2 * 2, END_BEAT * 2):
    beat = k / 2
    c = CH[chord_at(beat)]
    m = c[pattern[k % 8]] + 12
    n = int(0.9 * SR); tt = np.arange(n) / SR; f = hz(m)
    sig = np.sin(2 * np.pi * f * tt) + 0.35 * np.sin(2 * np.pi * 2 * f * tt) * np.exp(-tt * 9) + 0.12 * np.sin(2 * np.pi * 3 * f * tt) * np.exp(-tt * 14)
    sig *= env(n, 0.004, 0.32)
    add(keys, sig * 0.06 * (0.75 if k % 2 == 0 else 0.55), beat * B)

for beat in np.arange(4, END_BEAT, 4):
    for off, ln in ((0, 1.4), (2.5, 1.2)):
        b = beat + off
        if b >= END_BEAT: continue
        n = int(ln * B * SR + 0.15 * SR); tt = np.arange(n) / SR
        f = hz(ROOT[chord_at(b)])
        sig = np.sin(2 * np.pi * f * tt) + 0.2 * np.sin(2 * np.pi * 2 * f * tt)
        e = np.minimum(tt / 0.01, 1) * np.clip((n / SR - tt) / 0.15, 0, 1)
        add(bass, sig * e * 0.16, b * B)

def kick():
    n = int(0.35 * SR); tt = np.arange(n) / SR
    f = 50 + 70 * np.exp(-tt * 30)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tt * 11) * 0.5
def rim():
    n = int(0.18 * SR); tt = np.arange(n) / SR
    s = bp(rng.standard_normal(n), 1500, 4500) * np.exp(-tt * 40) * 0.5 + np.sin(2 * np.pi * 820 * tt) * np.exp(-tt * 60) * 0.25
    return s * 0.35
def shaker(v):
    n = int(0.08 * SR); tt = np.arange(n) / SR
    return hp(rng.standard_normal(n), 6000) * np.minimum(tt / 0.008, 1) * np.exp(-tt * 55) * 0.05 * v
for beat in range(6, END_BEAT):
    breath = 30 <= beat < 34  # the WhatsApp message lands in a lighter bar
    if beat % 2 == 0 and not breath: add(drums, kick(), beat * B)
    if beat % 2 == 1: add(drums, rim() * (0.6 if breath else 1), beat * B)
    for s_ in range(4): add(drums, shaker([0.5, 0.3, 0.8, 0.3][s_]), (beat + s_ / 4) * B)
for i, b in enumerate(np.arange(5, 6, 0.25)): add(drums, rim() * (0.3 + 0.2 * i), b * B)
for i, b in enumerate(np.arange(43, 44, 0.25)): add(drums, rim() * (0.3 + 0.2 * i), b * B)

# bell motif from the payment confirmation (beat 26) to the outro
motif = [(0, 72), (1.5, 74), (2, 76), (4, 77), (5.5, 76), (6, 72)]
for start in range(26, 44, 8):
    for off_, m in motif:
        bt = start + off_
        if bt >= END_BEAT: continue
        n = int(1.2 * SR); tt = np.arange(n) / SR; f = hz(m)
        sig = (np.sin(2 * np.pi * f * tt) + 0.25 * np.sin(2 * np.pi * 3 * f * tt) * np.exp(-tt * 6)) * env(n, 0.01, 0.5)
        add(keys, sig * 0.035, bt * B)

def chime(m, amp=0.09):
    n = int(1.6 * SR); tt = np.arange(n) / SR; f = hz(m)
    s = np.sin(2 * np.pi * f * tt) * np.exp(-tt * 3) + 0.4 * np.sin(2 * np.pi * f * 2.76 * tt) * np.exp(-tt * 9) + 0.2 * np.sin(2 * np.pi * f * 5.4 * tt) * np.exp(-tt * 16)
    return s * np.minimum(tt / 0.003, 1) * amp
def swell(length, amp=0.05, lo=300, hi=3000):
    n = int(length * SR); tt = np.arange(n) / SR
    return bp(rng.standard_normal(n), lo, hi) * (tt / length) ** 2 * amp
def click():
    n = int(0.06 * SR); tt = np.arange(n) / SR
    return (np.sin(2 * np.pi * 2100 * tt) * np.exp(-tt * 120) + bp(rng.standard_normal(n), 2000, 6000) * np.exp(-tt * 150) * 0.4) * 0.07
def tap():
    n = int(0.08 * SR); tt = np.arange(n) / SR
    return np.sin(2 * np.pi * 1400 * tt) * np.exp(-tt * 70) * 0.06
def tick(m):
    n = int(0.25 * SR); tt = np.arange(n) / SR
    return np.sin(2 * np.pi * hz(m) * tt) * np.exp(-tt * 25) * 0.035

# hook: label, the big "7", the two lines
add(sfx, chime(72, 0.05), 0.2)
n = int(2.2 * SR); tt = np.arange(n) / SR
add(sfx, (np.sin(2 * np.pi * hz(41) * tt) + 0.5 * np.sin(2 * np.pi * hz(53) * tt)) * np.minimum(tt / 0.02, 1) * np.exp(-tt * 1.8) * 0.16, 1 * B)
add(sfx, swell(1 * B, 0.05), 0)
add(sfx, chime(84, 0.06), 1 * B)
add(sfx, chime(77, 0.045), 2 * B); add(sfx, chime(81, 0.045), 3 * B)
for beat in (6, 14, 20, 30, 38, 44):
    add(sfx, swell(0.6, 0.03), beat * B - 0.6)
for i in range(3): add(sfx, tick([72, 76, 79][i]), (7 + i * 0.5) * B)        # plan cards
for beat, conf in ((12, 81), (17, 84), (22, None), (24, None), (40, None), (41, None), (42, None)):
    add(sfx, click(), beat * B)
    if conf: add(sfx, chime(conf, 0.045), beat * B + B / 2)
for i, beat in enumerate((40, 41, 42)): add(sfx, tick([77, 79, 81][i]), beat * B + 0.05)
add(sfx, chime(84, 0.04), 42.5 * B)                                           # 3 de 3
add(sfx, swell(0.4, 0.02, 800, 4000), 22 * B)                                 # sheet up
add(sfx, chime(79, 0.035), 24.5 * B)                                          # QR
for m in (77, 81, 84): add(sfx, chime(m, 0.04), 26.5 * B + (m - 77) * 0.02)   # pagamento confirmado
add(sfx, chime(79, 0.05), 31 * B)                                             # message arrives
add(sfx, tap(), 35 * B); add(sfx, chime(84, 0.04), 35.5 * B)                  # reply sent
for m in (53, 60, 64, 67, 69, 72): add(sfx, chime(m, 0.03), 44 * B)
n = int(3.4 * SR); tt = np.arange(n) / SR
fin = sum(np.sin(2 * np.pi * hz(m) * tt) for m in (41, 53, 57, 60, 64))
add(sfx, lp(fin, 2000) * np.minimum(tt / 0.05, 1) * np.exp(-tt * 0.9) * 0.05, 44 * B)
# --- shared room reverb
def reverb(x, wet, length=1.8):
    n = int(length * SR); tt = np.arange(n) / SR
    ir = rng.standard_normal(n) * np.exp(-tt * 3.2)
    ir = lp(ir, 5000)
    ir /= np.sqrt(np.sum(ir ** 2))
    return x + wet * fftconvolve(x, ir)[: len(x)]

music = pad + keys * 1.0 + bass + drums
music = reverb(music, 0.18)
fx = reverb(sfx, 0.35)
mix = music + fx * 0.85
# gentle end fade over the last 0.6s
tt = np.arange(N) / SR
mix *= np.clip((DUR - tt) / 0.6, 0, 1) ** 0.5
mix = hp(mix, 30)
# soft limiting
peak = np.max(np.abs(mix))
mix = mix / peak * 0.89
mix = np.tanh(mix * 1.15) / np.tanh(1.15)
st = np.stack([mix, mix], 1)
# subtle stereo width on keys/sfx via small delay on one side
d = int(0.012 * SR)
side = np.concatenate([np.zeros(d), (keys + fx * 0.5)[:-d]])
st[:, 0] += side * 0.15 / peak; st[:, 1] -= side * 0.15 / peak
st = np.clip(st, -1, 1)
wavfile.write(sys.argv[1] if len(sys.argv) > 1 else 'audio.wav', SR, (st * 32767).astype(np.int16))
print('ok', st.shape[0] / SR)
