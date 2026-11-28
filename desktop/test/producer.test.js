import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pressMix, buildOrderPackage } from "../src/core/producer.js";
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
  const r = await pressMix(file, out);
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
  assert.equal((await pressMix(quiet.file, path.join(dir, "q-press.wav"))).gainDb, 24);
});

test("an order's folder holds press files and the order sheet; a changed master stops it", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "order-"));
  const names = sittingNames({ seasonKey: "2027-ruiz-eleanor", sitting: 3, date: "2027-02-02" });
  const sides = [];
  for (const side of [1, 2]) {
    const { m } = await master(dir, names.master(side), Array(480).fill(0.2), Array(480).fill(-0.1));
    sides.push({ side, masterName: names.master(side), master: m, videos: [] });
  }
  const record = sittingRecord({ seasonKey: "2027-ruiz-eleanor", sitting: 3, startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:50:00Z", sides });
  await fsp.writeFile(path.join(dir, names.record), JSON.stringify(record));

  const pkg = await buildOrderPackage({ sittingDir: dir, order: { id: 1042, format: "vinyl", copies: 2, producer: "Northside Pressing" } });
  assert.equal(pkg.folderName, "for-producer-order-1042");
  assert.deepEqual(pkg.files.map((f) => f.name), [
    "2027-ruiz-eleanor_sitting-03_press-side-a_2027-02-02.wav",
    "2027-ruiz-eleanor_sitting-03_press-side-b_2027-02-02.wav",
    "2027-ruiz-eleanor_sitting-03_order-1042_2027-02-02.json",
  ]);
  assert.equal(pkg.sheet.format, "Vinyl record");
  assert.equal(pkg.sheet.files.length, 2);
  for (const f of pkg.files) assert.equal(f.sha512, await sha512File(f.local));

  await assert.rejects(buildOrderPackage({ sittingDir: dir, order: { id: 1, format: "8-track" } }), /Not a format/);
  // A master that changed since it was recorded is never sent.
  await fsp.appendFile(path.join(dir, names.master(2)), "x");
  await assert.rejects(buildOrderPackage({ sittingDir: dir, order: { id: 1043, format: "cassette" } }), /has changed since it was recorded/);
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
