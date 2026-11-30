import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pressMix, buildOrderPackage, READY_RATE } from "../src/core/producer.js";
import { SincResampler } from "../src/core/resample.js";
import { writeMaster, sittingRecord, sittingNames, sha512File } from "../src/core/sitting.js";
import { Dropbox } from "../src/core/dropbox.js";

async function master(dir, name, left, right) {
  const f = path.join(dir, `${name}-l`), r = path.join(dir, `${name}-r`);
  await fsp.writeFile(f, Buffer.from(Float32Array.from(left).buffer));
  await fsp.writeFile(r, Buffer.from(Float32Array.from(right).buffer));
  const t = (id, role, file, n) => ({ id, role, kind: "audio", info: { sampleRate: 48000 }, chunks: [{ index: 0, sampleCount: n, file }] });
  const out = path.join(dir, name);
  const m = await writeMaster({ fellowTracks: [t("fellow-audio", "fellow", f, left.length)], scholarTracks: [t("historian-audio", "historian", r, right.length)], chunkFile: (_t, c) => c.file, outFile: out });
  return { file: out, m };
}

test("the press mix centres both voices and levels the loudest moment to -1 dBFS", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "press-"));
  // The Senior Fellow speaks first (left), then the Scholar (right), quietly.
  const n = 4800;
  const left = Array.from({ length: n }, (_, i) => (i < n / 2 ? 0.1 * Math.sin(i / 7) : 0));
  const right = Array.from({ length: n }, (_, i) => (i >= n / 2 ? 0.05 * Math.sin(i / 5) : 0));
  const { file } = await master(dir, "m.wav", left, right);
  const out = path.join(dir, "press.wav");
  const r = await pressMix(file, out, { toRate: 48000 });
  const buf = await fsp.readFile(out);
  assert.equal(buf.readUInt16LE(20), 1); // PCM
  assert.equal(buf.readUInt16LE(34), 24);
  assert.equal(buf.readUInt16LE(22), 2);
  assert.equal(buf.readUInt32LE(40), n * 6);
  assert.equal(r.sha512, await sha512File(out));
  let peak = 0;
  for (let k = 0; k < n; k++) {
    const l = buf.readIntLE(44 + k * 6, 3), rr = buf.readIntLE(47 + k * 6, 3);
    assert.equal(l, rr);
    peak = Math.max(peak, Math.abs(l));
  }
  assert.ok(Math.abs(20 * Math.log10(peak / 8388607) + 1) < 0.01);
  assert.ok(r.gainDb > 18.9 && r.gainDb < 20.1, `gain ${r.gainDb}`); // 0.1 → -1 dBFS is about +19 dB
  // Silence is never lifted by more than 24 dB.
  const quiet = await master(dir, "q.wav", Array(100).fill(0.00001), Array(100).fill(0));
  assert.equal((await pressMix(quiet.file, path.join(dir, "q-press.wav"), { toRate: 48000 })).gainDb, 24);
});

test("the record-ready file is 44.1 kHz by default, the same length, and the tone survives", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "press-"));
  const n = 48000; // one second
  const tone = Array.from({ length: n }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 1000 * i) / 48000));
  const { file } = await master(dir, "t.wav", tone, Array(n).fill(0));
  const r = await pressMix(file, path.join(dir, "t-ready.wav"));
  assert.equal(r.sampleRate, READY_RATE);
  assert.equal(r.durationSeconds, 1);
  const buf = await fsp.readFile(path.join(dir, "t-ready.wav"));
  assert.equal(buf.readUInt32LE(24), 44100);
  assert.equal(buf.readUInt32LE(40), 44100 * 6);
  // The tone's peak sits at -1 dBFS after conversion.
  let peak = 0;
  for (let k = 1000; k < 43000; k++) peak = Math.max(peak, Math.abs(buf.readIntLE(44 + k * 6, 3)));
  assert.ok(Math.abs(20 * Math.log10(peak / 8388607) + 1) < 0.05);
});

test("the resampler keeps a tone below the new Nyquist and removes one above it", async () => {
  const run = async (hz) => {
    let i = 0;
    const src = { read: async (n) => Float32Array.from({ length: n }, () => Math.sin((2 * Math.PI * hz * i++) / 48000)) };
    const rs = new SincResampler(src, 48000, 44100);
    await rs.read(2000); // settle
    const v = await rs.read(4410);
    return Math.sqrt(v.reduce((a, x) => a + x * x, 0) / v.length);
  };
  const keep = await run(1000), cut = await run(23000);
  assert.ok(Math.abs(keep - Math.SQRT1_2) < 0.01, `1 kHz rms ${keep}`);
  assert.ok(cut < 0.01, `23 kHz should be gone, rms ${cut}`);
});

test("an order's folder holds the record-ready files and the order sheet; a changed file stops it", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "order-"));
  const names = sittingNames({ seasonKey: "2027-ruiz-eleanor", label: "formation", date: "2027-02-02" });
  await fsp.mkdir(path.join(dir, "raw"));
  const sides = [];
  for (const side of [1, 2]) {
    const { file, m } = await master(dir, names.archival(side), Array(480).fill(0.2), Array(480).fill(-0.1));
    const ready = await pressMix(file, path.join(dir, names.recordReady(side)));
    sides.push({ side, archivalName: names.archival(side), master: m, readyName: names.recordReady(side), ready });
  }
  const record = sittingRecord({ seasonKey: "2027-ruiz-eleanor", label: "formation", type: "season_episode", episode: "formation", startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:50:00Z", sides });
  await fsp.writeFile(path.join(dir, names.record), JSON.stringify(record));

  const out = path.join(dir, "out");
  const pkg = await buildOrderPackage({ sittingDir: dir, outRoot: out, order: { id: 1042, format: "vinyl", copies: 2, producer: "Northside Pressing" } });
  assert.equal(pkg.folderName, "for-producer-order-1042");
  assert.deepEqual(pkg.files.map((f) => f.name), [
    "2027-ruiz-eleanor_formation_record-ready-side-a_2027-02-02.wav",
    "2027-ruiz-eleanor_formation_record-ready-side-b_2027-02-02.wav",
    "2027-ruiz-eleanor_formation_order-1042_2027-02-02.json",
  ]);
  assert.equal(pkg.sheet.format, "Vinyl record");
  assert.equal(pkg.sheet.files.length, 2);
  for (const f of pkg.files) assert.equal(f.sha512, await sha512File(f.local));
  assert.ok(!(await fsp.readdir(pkg.dir)).some((f) => /archival/.test(f)), "the archival files are never in a vendor's folder");

  await assert.rejects(buildOrderPackage({ sittingDir: dir, outRoot: out, order: { id: 1, format: "vhs" } }), /Not something/);
  // A file that changed since it was filed is never sent.
  await fsp.appendFile(path.join(dir, names.recordReady(2)), "x");
  await assert.rejects(buildOrderPackage({ sittingDir: dir, outRoot: out, order: { id: 1043, format: "cassette" } }), /has changed since it was filed/);
});

test("Dropbox: one folder shared view-only, an existing link reused, and taken down", async () => {
  const calls = [];
  let linked = false;
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    let arg = null;
    try { arg = JSON.parse(opts.body?.toString() || "null"); } catch {}
    calls.push([u.replace(/^https:\/\/[^/]+/, ""), arg]);
    if (u.endsWith("/oauth2/token")) return new Response(JSON.stringify({ access_token: "a", expires_in: 3600 }), { status: 200 });
    if (u.endsWith("/create_shared_link_with_settings")) {
      if (linked) return new Response(JSON.stringify({ error_summary: "shared_link_already_exists/" }), { status: 409 });
      linked = true;
      return new Response(JSON.stringify({ url: "https://www.dropbox.com/scl/fo/x" }), { status: 200 });
    }
    if (u.endsWith("/list_shared_links")) return new Response(JSON.stringify({ links: [{ url: "https://www.dropbox.com/scl/fo/x" }] }), { status: 200 });
    if (u.endsWith("/revoke_shared_link")) {
      if (!linked) return new Response(JSON.stringify({ error_summary: "shared_link_not_found/" }), { status: 409 });
      linked = false;
      return new Response("null", { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const d = new Dropbox({ appKey: "k", refreshToken: "r", fetchImpl, wait: async () => {} });
  assert.equal(await d.share("/vault/x/for-producer-order-1"), "https://www.dropbox.com/scl/fo/x");
  const settings = calls.find(([u]) => u.endsWith("create_shared_link_with_settings"))[1].settings;
  assert.deepEqual(settings, { requested_visibility: "public", audience: "public", access: "viewer" });
  assert.equal(await d.share("/vault/x/for-producer-order-1"), "https://www.dropbox.com/scl/fo/x"); // already shared
  await d.unshare("https://www.dropbox.com/scl/fo/x");
  await d.unshare("https://www.dropbox.com/scl/fo/x"); // already gone: fine
  assert.equal(linked, false);

  // A sign-in from before sharing was allowed: a plain message, not a crash.
  const old = new Dropbox({ appKey: "k", refreshToken: "r", retries: 0, wait: async () => {}, fetchImpl: async (url) =>
    String(url).endsWith("/oauth2/token") ? new Response(JSON.stringify({ access_token: "a" }), { status: 200 }) : new Response(JSON.stringify({ error_summary: "missing_scope/", error: { ".tag": "missing_scope" } }), { status: 401 }) });
  await assert.rejects(old.share("/vault/x"), /connecting again, to allow sharing/);
});
