// Band-limited resampling (windowed sinc, Kaiser window), for the record-ready file at
// 44.1 kHz and for a Scholar who recorded at a different rate from the Speaker.
//
// Linear interpolation is fine for a level meter but audibly dulls and aliases speech.
// This keeps everything below the new Nyquist frequency (with a 0.95 safety margin)
// and removes what's above. Streams: reads its source in blocks, keeps a short history.

const TAPS = 32; // each side of the centre: 64 taps per output sample
const PHASES = 512; // the kernel, precomputed at 1/512-sample steps
const BETA = 8.6; // Kaiser window: about 90 dB stopband

function bessel0(x) {
  let sum = 1, term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) * (x / (2 * k));
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

function kernel(cutoff) {
  const table = new Float32Array((PHASES + 1) * 2 * TAPS);
  const i0beta = bessel0(BETA);
  for (let p = 0; p <= PHASES; p++) {
    const frac = p / PHASES;
    for (let k = -TAPS + 1; k <= TAPS; k++) {
      const x = k - frac; // distance from the output position to input sample k
      const w = Math.abs(x) >= TAPS ? 0 : bessel0(BETA * Math.sqrt(1 - (x / TAPS) ** 2)) / i0beta;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
      table[p * 2 * TAPS + (k + TAPS - 1)] = cutoff * sinc * w;
    }
  }
  return table;
}

// source: { read(n) → Float32Array of n samples (zeros past the end) }
export class SincResampler {
  constructor(source, fromRate, toRate) {
    this.source = source;
    this.step = fromRate / toRate;
    this.table = kernel(Math.min(1, toRate / fromRate) * 0.95);
    this.buf = new Float32Array(0); // input samples, buf[0] is input index `base`
    this.base = -TAPS; // start with silence before the first sample
    this.pos = 0; // next output's position in the input
    this.primed = false;
  }

  async #ensure(upTo) {
    const need = upTo - this.base + 1;
    if (need <= this.buf.length) return;
    const more = await this.source.read(Math.max(8192, need - this.buf.length));
    const merged = new Float32Array(this.buf.length + more.length);
    merged.set(this.buf);
    merged.set(more, this.buf.length);
    this.buf = merged;
  }

  async read(n) {
    if (!this.primed) {
      this.buf = new Float32Array(TAPS); // the silence before the start
      this.primed = true;
    }
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const centre = Math.floor(this.pos);
      await this.#ensure(centre + TAPS);
      const frac = this.pos - centre;
      const p = Math.round(frac * PHASES);
      const row = p * 2 * TAPS;
      let acc = 0;
      const start = centre - TAPS + 1 - this.base;
      for (let k = 0; k < 2 * TAPS; k++) acc += this.buf[start + k] * this.table[row + k];
      out[i] = acc;
      this.pos += this.step;
      // drop what no later output needs
      const drop = Math.floor(this.pos) - TAPS - this.base;
      if (drop > 65536) {
        this.buf = this.buf.slice(drop);
        this.base += drop;
      }
    }
    return out;
  }
}

// How many output samples `frames` input samples make.
export const resampledLength = (frames, fromRate, toRate) => Math.floor((frames * toRate) / fromRate);
