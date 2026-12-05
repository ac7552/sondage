import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { audioReport } from "../src/core/report.js";
import { bwfHeader, toPcm24 } from "../src/core/wav.js";

async function wav(file, channels, rate, fn, seconds) {
  const n = rate * seconds;
  const s = new Float32Array(n * channels);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) s[i * channels + c] = fn(i, c);
  const out = Buffer.alloc(s.length * 3);
  toPcm24(s, out);
  await fsp.writeFile(file, Buffer.concat([bwfHeader({ sampleRate: rate, channels, frames: n, bext: { description: "test" } }), out]));
}
const track = (role, n, processing = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }) => ({ role, info: { processing }, chunks: Array.from({ length: n }, (_, i) => ({ index: i })) });

test("the audio report passes a clean, full-band recording and flags what's worth a listen", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "report-"));
  let r = 7;
  const noise = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5);
  // Full band: noise plus a tone, in both channels.
  await wav(path.join(dir, "good.wav"), 2, 48000, (i, c) => 0.2 * Math.sin(i / (5 + c)) + 0.05 * noise(), 3);
  const good = await audioReport({ label: "voice-capsule-01", sides: [{ side: "Side A", file: path.join(dir, "good.wav"), tracks: [track("fellow", 3), track("historian", 3)] }] });
  assert.equal(good.verdict, "ok", JSON.stringify(good.sides[0].checks));

  // Muffled (only a low tone), a gap in the pieces, and noise suppression on.
  await wav(path.join(dir, "bad.wav"), 1, 48000, (i) => 0.3 * Math.sin((2 * Math.PI * 300 * i) / 48000), 3);
  const t = track("fellow", 3, { echoCancellation: false, noiseSuppression: true });
  t.chunks.splice(1, 1);
  const bad = await audioReport({ label: "addendum-01", solo: true, sides: [{ side: "Side A", file: path.join(dir, "bad.wav"), tracks: [t] }] });
  const by = Object.fromEntries(bad.sides[0].checks.map((c) => [c.check, c.status]));
  assert.equal(bad.verdict, "problem");
  assert.equal(by.processing, "problem");
  assert.equal(by.continuity, "problem");
  assert.equal(by["spectrum: Speaker"], "look");
});
