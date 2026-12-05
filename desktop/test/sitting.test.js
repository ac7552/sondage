import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { sittingNames, objectId, personSlug, writeSide, bextFor, sittingRecord, makeBag, checkBag, ingestBag, sha512File, pad2, groupSides, sideLetter } from "../src/core/sitting.js";
import { readInventory, verifyObject } from "../src/core/ocfl.js";
import { mirrorObject } from "../src/core/mirror.js";
import { detectSyncFolders, syncedBy, storageKind } from "../src/core/syncfolders.js";
import { parseWavHeader, eachWavBlock } from "../src/core/wav.js";

test("names: eight parts, lowercase, in their folders", async () => {
  const n = sittingNames({ object: "2027-ruiz-eleanor_capsule", type: "capsule", sitting: 1, date: "2027-02-02" });
  assert.equal(n.raw(1), "02-audio/2027-ruiz-eleanor_capsule_sitting-01_raw-side-a_2027-02-02.wav");
  assert.equal(n.mix(2), "02-audio/2027-ruiz-eleanor_capsule_sitting-01_mix-side-b_2027-02-02.wav");
  assert.equal(n.record, "03-records/2027-ruiz-eleanor_capsule_sitting-01_sitting-record_2027-02-02.json");
  assert.equal(n.premis, "03-records/2027-ruiz-eleanor_capsule_sitting-01_premis_2027-02-02.xml");
  assert.equal(n.technicalManifest, "01-documentation/2027-ruiz-eleanor_capsule_sitting-01_technical-manifest_2027-02-02.pdf");
  const season = sittingNames({ object: "2027-ruiz-eleanor_season", type: "season", episode: "formation", sitting: 2, date: "2027-03-09" });
  assert.equal(season.raw(1), "02-audio/2027-ruiz-eleanor_season-formation_sitting-02_raw-side-a_2027-03-09.wav");
  assert.equal(season.label, "Season · Formation, Sitting 02");
  assert.equal(sittingNames({ object: "2028-ruiz-eleanor_solo", type: "private_addendum", sitting: 3, date: "2028-01-05" }).raw(1), "02-audio/2028-ruiz-eleanor_solo_sitting-03_raw-side-a_2028-01-05.wav");
  for (const f of [n.raw(1), n.mix(1), n.record, n.premis, season.raw(2)]) assert.match(path.basename(f), /^[a-z0-9_.-]+$/);
  assert.throws(() => sittingNames({ object: "2027-ruiz-eleanor_season", type: "season", episode: "hobbies", sitting: 1, date: "2027-01-01" }), /Six Frames/);
  assert.throws(() => pad2(0), /1 to 99/);
  assert.equal(sideLetter(2), "b");
  assert.equal(personSlug({ surname: "Núñez", given: "María José" }), "nunez-maria-jose");
  assert.equal(personSlug({ seasonKey: "2027-ruiz-eleanor" }), "ruiz-eleanor");
  assert.throws(() => personSlug({}), /names/);

  // The year is the year of the object's first Sitting.
  const aip = await fsp.mkdtemp(path.join(os.tmpdir(), "aip-"));
  assert.equal(await objectId({ aipRoot: aip, person: "ruiz-eleanor", type: "capsule", date: "2027-02-02" }), "2027-ruiz-eleanor_capsule");
  await fsp.mkdir(path.join(aip, "2027-ruiz-eleanor_capsule"));
  assert.equal(await objectId({ aipRoot: aip, person: "ruiz-eleanor", type: "capsule", date: "2029-05-05" }), "2027-ruiz-eleanor_capsule");
  assert.equal(await objectId({ aipRoot: aip, person: "ruiz-eleanor", type: "solo", date: "2029-05-05" }), "2029-ruiz-eleanor_solo");
});

async function stage(dir, name, samples) {
  const f = path.join(dir, name);
  await fsp.writeFile(f, Buffer.from(new Float32Array(samples).buffer));
  return { file: f, length: samples.length };
}
const track = (id, role, rate, chunks) => ({ id, role, kind: "audio", info: { sampleRate: rate }, chunks: chunks.map((c, i) => ({ index: i, sampleCount: c.length, file: c.file })) });
const names = sittingNames({ object: "2027-alvarez-maria_capsule", type: "capsule", sitting: 1, date: "2027-02-02" });
const bext = bextFor({ names, sideNumber: 1, startedAt: "2027-02-02T19:00:00", people: { speaker: "María Álvarez", cls: "Dr. Reyes" } });

async function read(file) {
  const out = [];
  const h = await eachWavBlock(file, (s) => out.push(...s));
  return { h, s: out };
}

test("a side's raw file: Broadcast WAVE, 24-bit, 48 kHz, the Speaker left and the CLS right, untouched", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "side-"));
  const fellow = track("fellow-audio", "fellow", 48000, [await stage(dir, "f1", [0.5, -0.25, 0.125]), await stage(dir, "f2", [0.75])]);
  const scholar = track("historian-audio", "historian", 48000, [await stage(dir, "h1", [-0.5, 0.25])]);
  const facts = await writeSide({ fellowTracks: [fellow], scholarTracks: [scholar], chunkFile: (_t, c) => c.file, rawFile: path.join(dir, "raw.wav"), mixFile: path.join(dir, "mix.wav"), bext });
  const buf = await fsp.readFile(path.join(dir, "raw.wav"));
  assert.equal(buf.toString("ascii", 12, 16), "bext");
  assert.match(buf.toString("ascii", 20, 276), /left María Álvarez|left Mar/);
  const h = parseWavHeader(buf);
  assert.deepEqual([h.format, h.bitsPerSample, h.channels, h.sampleRate, h.dataBytes], [1, 24, 2, 48000, 4 * 2 * 3]);
  const { s } = await read(path.join(dir, "raw.wav"));
  const q = (v) => Math.round(v * 8388607) / 8388608;
  assert.deepEqual(s.map((v) => +v.toFixed(6)), [q(0.5), q(-0.5), q(-0.25), q(0.25), q(0.125), 0, q(0.75), 0].map((v) => +v.toFixed(6)));
  assert.equal(facts.raw.sha512, await sha512File(path.join(dir, "raw.wav")));
  assert.equal(facts.durationSeconds, +(4 / 48000).toFixed(3));
  // The mix: both voices together, centred, loudest moment at -1 dBFS.
  const mix = await read(path.join(dir, "mix.wav"));
  assert.equal(mix.h.channels, 2);
  const peak = Math.max(...mix.s.map(Math.abs));
  assert.ok(Math.abs(20 * Math.log10(peak) + 1) < 0.01);
  for (let i = 0; i < mix.s.length; i += 2) assert.equal(mix.s[i], mix.s[i + 1]);
});

test("a Solo addendum has one channel; a voice captured at 44.1 kHz is converted to 48 kHz", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "side-"));
  const fellow = track("fellow-audio", "fellow", 44100, [await stage(dir, "f", Array.from({ length: 4410 }, (_, i) => 0.3 * Math.sin(i / 20)))]);
  const facts = await writeSide({ fellowTracks: [fellow], scholarTracks: [], solo: true, chunkFile: (_t, c) => c.file, rawFile: path.join(dir, "raw.wav"), mixFile: path.join(dir, "mix.wav"), bext });
  const h = parseWavHeader(await fsp.readFile(path.join(dir, "raw.wav")));
  assert.deepEqual([h.channels, h.sampleRate, h.dataBytes], [1, 48000, 4800 * 3]);
  assert.deepEqual(facts.capturedAt, { speaker: 44100, scholar: null });
  const rec = sittingRecord({ names: sittingNames({ object: "2027-alvarez-maria_solo", type: "solo", sitting: 1, date: "2027-02-02" }), solo: true, startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:20:00Z", endedReason: "stopped_early", sides: [{ side: 1, raw: "02-audio/r.wav", mix: "02-audio/m.wav", facts }] });
  assert.equal(rec.type, "Solo addendum");
  assert.match(rec.channels["1"], /alone/);
  assert.match(rec.audio.notes[0], /44100 Hz and converted to 48 kHz/);
  assert.match(rec.ended.what_happened, /pressed Stop/);
});

test("filing: a BagIt bag in sip/, a new OCFL version in aip/, copied and checked elsewhere", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "file-"));
  const root = path.join(dir, "computer");
  const put = async (logical, text) => {
    const p = path.join(dir, "work", logical);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, text);
    return { src: p, logical, sha512: await sha512File(p), bytes: text.length };
  };
  const files = [await put(names.raw(1), "raw a"), await put(names.mix(1), "mix a"), await put(names.record, "{}")];
  const bag = await makeBag({ sipRoot: path.join(root, "sondage-archive/sip"), names, files });
  for (const f of ["bagit.txt", "bag-info.txt", "manifest-sha512.txt", "tagmanifest-sha512.txt"]) await fsp.access(path.join(bag, f));
  assert.match(await fsp.readFile(path.join(bag, "bag-info.txt"), "utf8"), /Payload-Oxum: 12\.3/);
  assert.equal((await checkBag(bag)).length, 3);
  const aip = path.join(root, "sondage-archive/aip");
  const placed = await ingestBag({ aipRoot: aip, names, bag });
  assert.equal(placed.version, "v1");
  assert.equal(placed.files[names.raw(1)], path.join(aip, "2027-alvarez-maria_capsule/v1/content", names.raw(1)));
  assert.equal(await fsp.readFile(path.join(aip, "0=ocfl_1.1"), "utf8"), "ocfl_1.1\n");
  // Filing the same recording again leaves it as it was.
  const again = await makeBag({ sipRoot: path.join(root, "sondage-archive/sip"), names, files: [await put(names.raw(1), "raw a")] });
  assert.equal((await ingestBag({ aipRoot: aip, names, bag: again })).version, "v1");
  // A different recording under the same name is refused.
  const clash = await makeBag({ sipRoot: path.join(root, "sondage-archive/sip"), names, files: [await put(names.raw(1), "other")] });
  await assert.rejects(ingestBag({ aipRoot: aip, names, bag: clash }), /different contents/);
  // A changed file in a bag is caught.
  const bad = await makeBag({ sipRoot: path.join(root, "sondage-archive/sip"), names, files: [await put(names.mix(1), "mix a")] });
  await fsp.appendFile(path.join(bad, "data", names.mix(1)), "!");
  await assert.rejects(checkBag(bad), /doesn't match/);
  // Copied to a cloud folder, checked file by file.
  const cloud = path.join(dir, "Google Drive/vault");
  await fsp.mkdir(cloud, { recursive: true });
  const r = await mirrorObject({ from: aip, to: path.join(cloud, "sondage-archive/aip"), id: "2027-alvarez-maria_capsule" });
  assert.equal(r.files, 3);
  assert.ok((await verifyObject(path.join(cloud, "sondage-archive/aip/2027-alvarez-maria_capsule"))).ok);
  assert.equal((await readInventory(path.join(aip, "2027-alvarez-maria_capsule"))).id, "2027-alvarez-maria_capsule");
});

test("tracks are sorted into sides; one from before sides counts as Side A", () => {
  const t = (id, role, side, n = 1) => ({ id, role, kind: "audio", info: side ? { side } : {}, chunks: Array(n).fill({}) });
  const sides = groupSides({ a: t("fellow-audio", "fellow", 1), b: t("historian-audio", "historian", 1), e: t("fellow-audio-2", "fellow", 2), f: t("historian-audio-2", "historian", 2), i: t("fellow-audio-old", "fellow", null), j: t("x", "fellow", 2, 0) });
  assert.deepEqual(sides.map((s) => s.side), [1, 2]);
  assert.deepEqual(sides[0].fellowAudio.map((x) => x.id), ["fellow-audio", "fellow-audio-old"]);
  assert.deepEqual(sides[1].scholarAudio.map((x) => x.id), ["historian-audio-2"]);
});

test("kinds of storage: this computer, a cloud, a drive", () => {
  const folders = [{ label: "Google Drive", path: "/Users/e/Library/CloudStorage/GoogleDrive-e/My Drive", kind: "google-drive" }];
  assert.equal(storageKind("/Users/e/Library/CloudStorage/GoogleDrive-e/My Drive/vault", folders, "darwin"), "cloud");
  assert.equal(storageKind("/Volumes/Backup/vault", folders, "darwin"), "drive");
  assert.equal(storageKind("/Users/e/Desktop/vault", folders, "darwin"), "computer");
  assert.equal(storageKind("/media/e/USB/vault", [], "linux"), "drive");
});

test("Google Drive, Dropbox and iCloud folders are found where their apps put them", () => {
  const home = "/Users/eleanor";
  const dirs = new Set([
    `${home}/Library/CloudStorage`,
    `${home}/Library/CloudStorage/GoogleDrive-eleanor@gmail.com`,
    `${home}/Library/CloudStorage/GoogleDrive-eleanor@gmail.com/My Drive`,
    `${home}/Library/CloudStorage/GoogleDrive-eleanor@gmail.com/Shared drives`,
    `${home}/Library/CloudStorage/Dropbox`,
    `${home}/Library/Mobile Documents/com~apple~CloudDocs`,
  ]);
  const io = {
    isDir: (p) => dirs.has(p),
    list: (p) => [...dirs].filter((d) => path.posix.dirname(d) === p).map((d) => path.posix.basename(d)),
  };
  const found = detectSyncFolders({ home, platform: "darwin", io });
  assert.deepEqual(found.map((f) => f.label), ["Google Drive", "Dropbox", "iCloud Drive"]);
  assert.equal(found[0].path, `${home}/Library/CloudStorage/GoogleDrive-eleanor@gmail.com/My Drive`);
  assert.equal(syncedBy(`${found[0].path}/vault`, found).label, "Google Drive");
  assert.equal(syncedBy(`${home}/Desktop/vault`, found), null);
  assert.equal(syncedBy(`${home}/Library/CloudStorage/Dropbox-other/vault`, found), null);
  assert.deepEqual(detectSyncFolders({ home, platform: "darwin", io: { isDir: () => false, list: () => [] } }), []);
  // The older layout: ~/Google Drive/My Drive is offered once, as the inner folder.
  const old = new Set([`${home}/Google Drive`, `${home}/Google Drive/My Drive`]);
  const linux = detectSyncFolders({ home, platform: "linux", io: { isDir: (p) => old.has(p), list: () => [] } });
  assert.deepEqual(linux.map((f) => f.path), [`${home}/Google Drive/My Drive`]);
});
