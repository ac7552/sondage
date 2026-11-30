// The audio report: what a Licensed Sound Professional reviews to confirm a recording
// is fit to keep. (Our recommendation: the LSP reviews this evidence, and listens to
// any stretch it flags, rather than listening to all 44 minutes of every recording.)
//
// For each side of the archival file it checks:
//   format      — 32-bit float, the rate recorded, one voice per channel
//   processing  — that echo cancellation, noise suppression and automatic gain were off
//   continuity  — every 10-second piece arrived, in order, none missing
//   level       — peak and RMS per voice, how many samples clipped, long silences
//   spectrum    — how much energy is above 10 kHz, compared with the voice band (100 Hz–4 kHz). Compressed
//                 audio (a call, an MP3) has almost none; an uncompressed voice has some.
// Each check is "ok", "look" (worth a listen) or "problem".

import fsp from "node:fs/promises";
import { parseWavHeader } from "./wav.js";

const BLOCK = 48000;

// Real FFT magnitude of a power-of-two block (radix-2, in place).
function fftPower(x) {
  const n = x.length;
  const re = Float64Array.from(x);
  const im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const a = i + k, b = a + len / 2;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  const p = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) p[k] = re[k] * re[k] + im[k] * im[k];
  return p;
}

const db = (v) => (v > 0 ? +(20 * Math.log10(v)).toFixed(1) : -Infinity);

// Facts about one channel of one side.
async function channelFacts(file) {
  const fh = await fsp.open(file, "r");
  try {
    const head = Buffer.alloc(256);
    await fh.read(head, 0, 256, 0);
    const h = parseWavHeader(head);
    const ch = h.channels;
    const frames = h.dataBytes / (4 * ch);
    const per = Array.from({ length: ch }, () => ({ peak: 0, sumSq: 0, clipped: 0, silentRun: 0, longestSilence: 0, hf: 0, mid: 0, voiced: 0 }));
    const N = 4096;
    const binHz = h.sampleRate / N;
    const buf = Buffer.alloc(BLOCK * 4 * ch);
    for (let done = 0; done < frames; done += BLOCK) {
      const n = Math.min(BLOCK, frames - done);
      await fh.read(buf, 0, n * 4 * ch, h.dataOffset + done * 4 * ch);
      const s = new Float32Array(buf.buffer, buf.byteOffset, n * ch);
      for (let c = 0; c < ch; c++) {
        const f = per[c];
        const x = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const v = s[i * ch + c];
          x[i] = v;
          const a = Math.abs(v);
          if (a > f.peak) f.peak = a;
          if (a >= 0.999) f.clipped++;
          f.sumSq += v * v;
          if (a < 0.0005) { f.silentRun++; if (f.silentRun > f.longestSilence) f.longestSilence = f.silentRun; } else f.silentRun = 0;
        }
        // one spectrum per second, from where the voice is (skip near-silence)
        if (n >= N) {
          const w = x.subarray(0, N);
          let e = 0;
          for (let i = 0; i < N; i++) e += w[i] * w[i];
          if (e / N > 1e-6) {
            const win = new Float32Array(N);
            for (let i = 0; i < N; i++) win[i] = w[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
            const p = fftPower(win);
            for (let k = 0; k < p.length; k++) {
              const hz = k * binHz;
              if (hz >= 100 && hz < 4000) f.mid += p[k];
              else if (hz >= 10000 && hz < Math.min(16000, h.sampleRate / 2)) f.hf += p[k];
            }
            f.voiced++;
          }
        }
      }
    }
    return {
      sampleRate: h.sampleRate,
      format: h.format,
      bits: h.bitsPerSample,
      channels: ch,
      seconds: +(frames / h.sampleRate).toFixed(3),
      per: per.map((f) => ({
        peak_dbfs: db(f.peak),
        rms_dbfs: db(Math.sqrt(f.sumSq / Math.max(1, frames))),
        clipped_samples: f.clipped,
        longest_silence_seconds: +(f.longestSilence / h.sampleRate).toFixed(1),
        hf_ratio_db: f.voiced && f.mid > 0 ? +(10 * Math.log10(Math.max(f.hf, 1e-30) / f.mid)).toFixed(1) : null,
      })),
    };
  } finally {
    await fh.close();
  }
}

const verdict = (checks) => (checks.some((c) => c.status === "problem") ? "problem" : checks.some((c) => c.status === "look") ? "look" : "ok");

// sides: [{ side: "Side A", file, tracks: [staged track info for this side] }]
// solo: recorded alone (one channel).
export async function audioReport({ label, sides, solo = false, madeAt = new Date() }) {
  const out = [];
  for (const s of sides) {
    const f = await channelFacts(s.file);
    const who = solo ? ["Speaker"] : ["Speaker", "Scholar"];
    const checks = [];
    const formatOk = f.format === 3 && f.bits === 32 && f.channels === who.length && f.sampleRate >= 44100;
    checks.push({ check: "format", status: formatOk ? "ok" : "problem", says: `${f.bits}-bit ${f.format === 3 ? "float" : "PCM"}, ${f.sampleRate} Hz, ${f.channels} channel${f.channels > 1 ? "s" : ""}` });

    const processing = (s.tracks || []).map((t) => t.info?.processing).filter(Boolean);
    const on = processing.flatMap((p) => Object.entries(p).filter(([k, v]) => v === true && /echo|noise|gain/i.test(k)).map(([k]) => k));
    checks.push({ check: "processing", status: on.length ? "problem" : processing.length ? "ok" : "look", says: on.length ? `Turned on by the browser: ${[...new Set(on)].join(", ")}` : processing.length ? "Echo cancellation, noise suppression and automatic gain were all off." : "The browser didn't say whether its processing was off." });

    const gaps = [];
    for (const t of s.tracks || []) {
      const seqs = (t.chunks || []).map((c) => c.index).sort((a, b) => a - b);
      for (let i = 1; i < seqs.length; i++) if (seqs[i] !== seqs[i - 1] + 1) gaps.push(`${t.role} piece ${seqs[i - 1] + 1}`);
    }
    checks.push({ check: "continuity", status: gaps.length ? "problem" : "ok", says: gaps.length ? `Missing: ${gaps.join(", ")}` : `Every piece arrived (${(s.tracks || []).reduce((n, t) => n + (t.chunks?.length || 0), 0)} pieces).` });

    f.per.forEach((p, i) => {
      const name = who[i] || `Channel ${i + 1}`;
      const status = p.clipped_samples > 100 ? "problem" : p.clipped_samples > 0 || p.peak_dbfs < -40 ? "look" : "ok";
      checks.push({ check: `level: ${name}`, status, says: `Peak ${p.peak_dbfs} dBFS, average ${p.rms_dbfs} dBFS, ${p.clipped_samples} clipped samples, longest silence ${p.longest_silence_seconds}s.` });
      if (p.hf_ratio_db !== null) {
        const st = p.hf_ratio_db < -55 ? "look" : "ok";
        checks.push({ check: `spectrum: ${name}`, status: st, says: `Above 10 kHz is ${p.hf_ratio_db} dB below the voice band.${st === "look" ? " Very little high-frequency sound: worth a listen in case it was compressed or the microphone is muffled." : ""}` });
      }
      if (p.longest_silence_seconds > 30) checks.push({ check: `silence: ${name}`, status: "look", says: `${p.longest_silence_seconds}s of silence in one stretch.` });
    });
    out.push({ side: s.side, seconds: f.seconds, verdict: verdict(checks), checks });
  }
  return {
    recording: label,
    made_at: new Date(madeAt).toISOString(),
    verdict: verdict(out.map((s) => ({ status: s.verdict }))),
    sides: out,
    how_to_read: "ok: nothing to do. look: listen to that stretch. problem: the recording may not be fit to keep as it is.",
  };
}
