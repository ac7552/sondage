import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { addVersion, readInventory, verifyObject, locate, openObject, INVENTORY_TYPE } from "../src/core/ocfl.js";
import { premisXml, sondageManifest } from "../src/core/premis.js";
import { execFileSync } from "node:child_process";

const sha = (t) => crypto.createHash("sha512").update(t).digest("hex");
async function src(dir, name, text) {
  const f = path.join(dir, name);
  await fsp.writeFile(f, text);
  return { src: f, sha512: sha(text) };
}

test("an archive gets a new version for each Sitting; earlier versions never change", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ocfl-"));
  const root = path.join(dir, "sondage-archive");
  const a = await src(dir, "a", "side a");
  const r1 = await addVersion(root, "2027-ruiz-eleanor", [{ ...a, logical: "03-sittings/sitting-01/a.wav" }], { message: "Sitting 01 filed", user: { name: "Sondage desktop app" } });
  assert.equal(r1.version, "v1");
  const b = await src(dir, "b", "side b");
  const same = await src(dir, "c", "side a"); // identical contents: kept once
  const r2 = await addVersion(root, "2027-ruiz-eleanor", [{ ...b, logical: "03-sittings/sitting-02/b.wav" }, { ...same, logical: "03-sittings/sitting-02/copy.wav" }]);
  assert.equal(r2.version, "v2");

  assert.equal(fs.readFileSync(path.join(root, "0=ocfl_1.1"), "utf8"), "ocfl_1.1\n");
  const obj = path.join(root, "2027-ruiz-eleanor");
  assert.equal(fs.readFileSync(path.join(obj, "0=ocfl_object_1.1"), "utf8"), "ocfl_object_1.1\n");
  const inv = await readInventory(obj);
  assert.equal(inv.type, INVENTORY_TYPE);
  assert.equal(inv.digestAlgorithm, "sha512");
  assert.equal(inv.head, "v2");
  // v2's state is the whole archive; the identical file wasn't copied again
  assert.deepEqual(Object.values(inv.versions.v2.state).flat().sort(), ["03-sittings/sitting-01/a.wav", "03-sittings/sitting-02/b.wav", "03-sittings/sitting-02/copy.wav"]);
  assert.deepEqual(inv.manifest[a.sha512], ["v1/content/03-sittings/sitting-01/a.wav"]);
  assert.equal(fs.existsSync(path.join(obj, "v2/content/03-sittings/sitting-02/copy.wav")), false);
  // sidecars, and the root inventory matches the newest version's
  const text = fs.readFileSync(path.join(obj, "inventory.json"), "utf8");
  assert.equal(fs.readFileSync(path.join(obj, "inventory.json.sha512"), "utf8"), `${sha(text)} inventory.json\n`);
  assert.equal(fs.readFileSync(path.join(obj, "v2/inventory.json"), "utf8"), text);
  assert.notEqual(fs.readFileSync(path.join(obj, "v1/inventory.json"), "utf8"), text); // v1 untouched

  const where = await locate(root, "2027-ruiz-eleanor", "03-sittings/sitting-02");
  assert.deepEqual(where.files.map((f) => f.name).sort(), ["b.wav", "copy.wav"]);
  assert.equal(where.files.find((f) => f.name === "copy.wav").path, path.join(obj, "v1/content/03-sittings/sitting-01/a.wav"));

  // nothing kept is ever replaced
  const changed = await src(dir, "d", "different");
  await assert.rejects(addVersion(root, "2027-ruiz-eleanor", [{ ...changed, logical: "03-sittings/sitting-01/a.wav" }]), /different contents/);
  assert.equal((await verifyObject(obj)).ok, true);
});

test("the regular check finds a changed or missing file, and a tampered inventory", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ocfl-"));
  const root = path.join(dir, "sondage-archive");
  const a = await src(dir, "a", "side a");
  const b = await src(dir, "b", "side b");
  await addVersion(root, "x", [{ ...a, logical: "s/a.wav" }, { ...b, logical: "s/b.wav" }]);
  const obj = path.join(root, "x");
  let r = await verifyObject(obj);
  assert.deepEqual([r.ok, r.files, r.versions], [true, 2, 1]);
  fs.appendFileSync(path.join(obj, "v1/content/s/a.wav"), "!");
  fs.rmSync(path.join(obj, "v1/content/s/b.wav"));
  r = await verifyObject(obj);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ["v1/content/s/a.wav has changed.", "v1/content/s/b.wav is missing."]);
  fs.appendFileSync(path.join(obj, "inventory.json"), " ");
  assert.match((await verifyObject(obj)).problems[0], /doesn't match its own fingerprint/);
});

test("an archive from before (Sittings in v1, no inventory) is adopted as it stands", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ocfl-"));
  const root = path.join(dir, "sondage-archive");
  const old = path.join(root, "2027-ruiz-eleanor/v1/content/03-sittings/sitting-03");
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, "m.wav"), "old sitting");
  const { inv } = await openObject(root, "2027-ruiz-eleanor");
  assert.deepEqual(inv.manifest[sha("old sitting")], ["v1/content/03-sittings/sitting-03/m.wav"]);
  const n = await src(dir, "n", "new sitting");
  assert.equal((await addVersion(root, "2027-ruiz-eleanor", [{ ...n, logical: "03-sittings/sitting-04/m.wav" }])).version, "v2");
  assert.equal(fs.readFileSync(path.join(old, "m.wav"), "utf8"), "old sitting");
  assert.equal((await verifyObject(path.join(root, "2027-ruiz-eleanor"))).ok, true);
});

test("the preservation record is well-formed PREMIS 3 with fixity, formats, events and rights", () => {
  const xml = premisXml({
    sitting: { object: "2027-ruiz-eleanor_capsule", entity: "2027-ruiz-eleanor_capsule/x", label: "Voice Capsule, Sitting 03", startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:50:00Z", sides: [{ side: 1, startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:22:00Z" }, { side: 2, startedAt: "2027-02-02T19:27:00Z", endedAt: "2027-02-02T19:49:00Z" }] },
    files: [
      { logical: "02-audio/x_raw-side-a_2027-02-02.wav", name: "x_raw-side-a_2027-02-02.wav", sha512: "a".repeat(128), bytes: 10, side: 1, what: "Side A raw <left & right>" },
      { logical: "01-documentation/x_technical-manifest_2027-02-02.pdf", name: "x_technical-manifest_2027-02-02.pdf", sha512: "b".repeat(128), bytes: 5 },
    ],
    people: { fellow: "Eleanor Ruiz", scholar: "Dr. Samuel Reyes", liaison: "Marco Ruiz" },
    software: { app: "Sondage Studio", version: "0.1.0", os: "darwin arm64" },
    tracks: [
      { id: "fellow-audio", role: "fellow", kind: "audio", info: { sampleRate: 48000, device: { label: "MacBook Pro Microphone" } }, chunks: [{}, {}], link: "f".repeat(64) },
      { id: "historian-audio", role: "historian", kind: "audio", info: { sampleRate: 48000, device: { label: "Yeti" }, browser: "Chrome 140" }, chunks: [{}, {}, {}], link: "c".repeat(64) },
    ],
    filedAt: "2027-02-02T19:51:00Z", version: "v3",
  });
  const f = path.join(os.tmpdir(), `premis-${process.pid}.xml`);
  fs.writeFileSync(f, xml);
  try {
    execFileSync("xmllint", ["--noout", f]); // well-formed (if xmllint is installed)
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  for (const expected of ["fmt/2", "Broadcast WAVE", "Portable Document Format", "<premis:messageDigestAlgorithm>SHA-512</premis:messageDigestAlgorithm>", `<premis:messageDigest>${"a".repeat(128)}</premis:messageDigest>`,
    "<premis:eventType>capture</premis:eventType>", "<premis:eventType>transfer</premis:eventType>", "<premis:eventType>ingestion</premis:eventType>", "<premis:eventType>fixity check</premis:eventType>",
    "in 3 pieces", "version v3", "BagIt", "Eleanor Ruiz", "Dr. Samuel Reyes", "Marco Ruiz", "Chrome 140", "Yeti", "Side A raw &lt;left &amp; right&gt;", "Sondage holds no copy", "no AI was involved"]) {
    assert.ok(xml.includes(expected), `missing: ${expected}`);
  }
  assert.match(sondageManifest({ object: "2027-ruiz-eleanor_solo", solo: true }), /THIS IS A SOLO ADDENDUM/);
  assert.doesNotMatch(sondageManifest({ object: "2027-ruiz-eleanor_capsule" }), /SOLO ADDENDUM/);
});

test("a copy elsewhere is exact, made inventories last, and only adds what's new", async () => {
  const { mirrorObject } = await import("../src/core/mirror.js");
  const { addVersion, verifyObject } = await import("../src/core/ocfl.js");
  const fspm = (await import("node:fs/promises")).default;
  const pathm = (await import("node:path")).default;
  const osm = (await import("node:os")).default;
  const crypto = (await import("node:crypto")).default;
  const dir = await fspm.mkdtemp(pathm.join(osm.tmpdir(), "mirror-"));
  const src = pathm.join(dir, "a/sondage-archive"), dest = pathm.join(dir, "b/sondage-archive");
  await fspm.mkdir(pathm.join(dir, "b"));
  const put = async (name, text) => {
    const f = pathm.join(dir, name);
    await fspm.writeFile(f, text);
    return { src: f, logical: `03-sittings/x/${name}`, sha512: crypto.createHash("sha512").update(text).digest("hex") };
  };
  await addVersion(src, "2027-a-b", [await put("one.txt", "one")]);
  assert.equal((await mirrorObject({ from: src, to: dest, id: "2027-a-b" })).copied, 2);
  await addVersion(src, "2027-a-b", [await put("two.txt", "two")]);
  const r = await mirrorObject({ from: src, to: dest, id: "2027-a-b" });
  assert.equal(r.copied, 1); // only v2's new file; nothing from v1 again
  assert.ok((await verifyObject(pathm.join(dest, "2027-a-b"))).ok);
  await assert.rejects(mirrorObject({ from: src, to: pathm.join(dir, "unplugged/drive/sondage-archive"), id: "2027-a-b" }), /isn't reachable/);
});
