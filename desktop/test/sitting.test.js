import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { sittingNames, recordingLabel, writeMaster, sittingRecord, fileSitting, fileConfirmation, sha512File, audioSegments, pad2, groupSides, joinChunks, sideLetter } from "../src/core/sitting.js";
import { readInventory } from "../src/core/ocfl.js";
import { detectSyncFolders, syncedBy } from "../src/core/syncfolders.js";
import { parseWavHeader } from "../src/core/wav.js";

test("names: {season-key}_{recording}_{what}_{date}, archival in raw/, record-ready beside it", () => {
  const n = sittingNames({ seasonKey: "2027-alvarez-maria", label: "formation", date: "2027-02-02" });
  assert.equal(n.archival(1), "raw/2027-alvarez-maria_formation_archival-side-a_2027-02-02.wav");
  assert.equal(n.recordReady(2), "2027-alvarez-maria_formation_record-ready-side-b_2027-02-02.wav");
  assert.equal(n.record, "2027-alvarez-maria_formation_sitting-record_2027-02-02.json");
  assert.equal(n.lsp, "2027-alvarez-maria_formation_lsp-confirmation_2027-02-02.json");
  assert.equal(`${n.storage}/${n.object} · ${n.logical}`, "sondage-archive/2027-alvarez-maria · 03-sittings/formation");
  assert.equal(n.premis, "2027-alvarez-maria_formation_premis_2027-02-02.xml");
  for (const name of [n.archival(1), n.recordReady(1), n.record, n.premis, n.object, ...n.logical.split("/")]) assert.match(name, /^[a-z0-9_./-]+$/);
  assert.equal(sideLetter(2), "b");
  assert.equal(recordingLabel({ type: "voice_capsule", number: 1 }), "voice-capsule-01");
  assert.equal(recordingLabel({ type: "private_addendum", number: 3 }), "addendum-03");
  assert.equal(recordingLabel({ type: "season_episode", episode: "kinship" }), "kinship");
  assert.throws(() => recordingLabel({ type: "season_episode", episode: "hobbies" }), /Six Frames/);
  assert.equal(sittingNames({ seasonKey: "2027-alvarez-maria", sitting: 2, date: "2027-02-02" }).label, "voice-capsule-02");
});

test("a missing or malformed Season, or a bad Sitting number, is refused", () => {
  assert.throws(() => sittingNames({ seasonKey: null, sitting: 1, date: "2027-02-02" }), /Season isn't set up/);
  assert.throws(() => sittingNames({ seasonKey: "2027-Alvarez-María", sitting: 1, date: "2027-02-02" }), /Season isn't set up/);
  assert.throws(() => pad2(0), /1 to 99/);
  assert.equal(pad2(12), "12");
});

async function stage(dir, name, samples) {
  const file = path.join(dir, name);
  await fsp.writeFile(file, Buffer.from(Float32Array.from(samples).buffer));
  return file;
}
const track = (id, role, rate, chunks) => ({ id, role, kind: "audio", info: { sampleRate: rate }, chunks: chunks.map((c, i) => ({ index: i, sampleCount: c.length, file: c.file })) });

test("the master puts the Senior Fellow on the left and the Scholar on the right, raw", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sitting-"));
  const f1 = Array.from({ length: 1000 }, (_, i) => i / 1000);
  const f2 = Array.from({ length: 1000 }, (_, i) => -i / 1000);
  const s1 = Array.from({ length: 1500 }, (_, i) => 0.5);
  const fellow = track("fellow-audio", "fellow", 48000, [{ length: 1000, file: await stage(dir, "f1", f1) }, { length: 1000, file: await stage(dir, "f2", f2) }]);
  const scholar = track("historian-audio", "historian", 48000, [{ length: 1500, file: await stage(dir, "s1", s1) }]);
  const out = path.join(dir, "master.wav");
  const m = await writeMaster({ fellowTracks: [fellow], scholarTracks: [scholar], chunkFile: (_t, c) => c.file, outFile: out });

  assert.equal(m.frames, 2000);
  assert.equal(m.sha512, await sha512File(out));
  const buf = await fsp.readFile(out);
  const h = parseWavHeader(buf);
  assert.deepEqual([h.format, h.channels, h.bitsPerSample, h.sampleRate, h.dataBytes], [3, 2, 32, 48000, 2000 * 8]);
  const s = new Float32Array(buf.buffer.slice(buf.byteOffset + h.dataOffset, buf.byteOffset + h.dataOffset + h.dataBytes));
  assert.equal(s[2 * 500], Math.fround(0.5)); // left: Senior Fellow, unaltered
  assert.equal(s[2 * 1500], Math.fround(-0.5)); // second piece follows the first
  assert.equal(s[2 * 10 + 1], 0.5); // right: Scholar
  assert.equal(s[2 * 1700 + 1], 0); // the Scholar's shorter track is padded with silence
});

test("a Scholar recorded at another rate is converted; the Senior Fellow never is", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sitting-"));
  const fellow = track("fellow-audio", "fellow", 48000, [{ length: 960, file: await stage(dir, "f", Array(960).fill(0.25)) }]);
  const scholar = track("historian-audio", "historian", 24000, [{ length: 480, file: await stage(dir, "s", Array(480).fill(0.75)) }]);
  const m = await writeMaster({ fellowTracks: [fellow], scholarTracks: [scholar], chunkFile: (_t, c) => c.file, outFile: path.join(dir, "m.wav") });
  assert.equal(m.frames, 960);
  assert.equal(m.scholarResampledFrom, 24000);
  const rec = sittingRecord({ seasonKey: "2027-alvarez-maria", label: "voice-capsule-01", startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:20:00Z", sides: [{ side: 1, archivalName: "m.wav", master: m }] });
  assert.match(rec.sides[0].archival.audio.note, /converted from 24000 Hz/);
});

test("a recording made alone has one channel", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sitting-"));
  const fellow = track("fellow-audio", "fellow", 48000, [{ length: 500, file: await stage(dir, "f", Array(500).fill(0.3)) }]);
  const m = await writeMaster({ fellowTracks: [fellow], scholarTracks: [], chunkFile: (_t, c) => c.file, outFile: path.join(dir, "solo.wav"), mono: true });
  const h = parseWavHeader(await fsp.readFile(path.join(dir, "solo.wav")));
  assert.deepEqual([h.channels, h.dataBytes, m.channels], [1, 2000, 1]);
  const rec = sittingRecord({ seasonKey: "2027-alvarez-maria", label: "addendum-01", type: "private_addendum", number: 1, solo: true, startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:20:00Z", sides: [{ side: 1, archivalName: "raw/a.wav", master: m }] });
  assert.equal(rec.type, "Private addendum");
  assert.match(rec.channels["1"], /recorded alone/);
  assert.match(rec.sides[0].archival.audio.format, /one channel/);
});

test("segments are ordered, and filing never overwrites a different master", async () => {
  const order = audioSegments({
    a: { id: "fellow-audio-2", role: "fellow", kind: "audio", chunks: [1] },
    b: { id: "fellow-audio", role: "fellow", kind: "audio", chunks: [1] },
    c: { id: "historian-audio", role: "historian", kind: "audio", chunks: [1] },
    d: { id: "fellow-video", role: "fellow", kind: "video", chunks: [1] },
  }, "fellow").map((t) => t.id);
  assert.deepEqual(order, ["fellow-audio", "fellow-audio-2"]);

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sitting-"));
  const fellow = track("fellow-audio", "fellow", 48000, [{ length: 100, file: await stage(dir, "f", Array(100).fill(0.1)) }]);
  const master = await writeMaster({ fellowTracks: [fellow], scholarTracks: [], chunkFile: (_t, c) => c.file, outFile: path.join(dir, "m.wav") });
  const names = sittingNames({ seasonKey: "2027-alvarez-maria", label: "voice-capsule-01", date: "2027-02-02" });
  const record = sittingRecord({ seasonKey: "2027-alvarez-maria", label: names.label, startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:20:00Z", sides: [{ side: 1, archivalName: names.archival(1), master }] });
  const root = path.join(dir, "vault");
  const files = [{ src: path.join(dir, "m.wav"), name: names.archival(1), sha512: master.sha512 }];
  const stageDir = await fsp.mkdtemp(path.join(os.tmpdir(), "stage-"));
  const file = (extra = {}) => fileSitting({ root, names, files, record, stageDir, about: "ABOUT THIS ARCHIVE\n", premisFor: ({ version }) => `<premis version="${version}"/>\n`, ...extra });
  const placed = await file();
  assert.equal(placed.version, "v1");
  const where = placed.files[names.archival(1)];
  assert.equal(where, path.join(root, "sondage-archive/2027-alvarez-maria/v1/content/03-sittings/voice-capsule-01/raw/2027-alvarez-maria_voice-capsule-01_archival-side-a_2027-02-02.wav"));
  assert.equal(placed.dir, path.join(root, "sondage-archive/2027-alvarez-maria/v1/content/03-sittings/voice-capsule-01"));
  const saved = JSON.parse(await fsp.readFile(placed.record, "utf8"));
  assert.equal(saved.sides[0].archival.sha512, await sha512File(where));
  assert.equal(saved.duration_seconds, +(100 / 48000).toFixed(3));
  assert.equal(saved.channels["1 (left)"], "Speaker");
  assert.equal(saved.ended.reason, "completed");

  assert.equal(await fsp.readFile(placed.premis, "utf8"), '<premis version="v1"/>\n');
  assert.equal(await fsp.readFile(path.join(root, "sondage-archive/2027-alvarez-maria/v1/content/00-about-this-archive/about-this-archive.txt"), "utf8"), "ABOUT THIS ARCHIVE\n");

  assert.equal((await file()).version, "v1"); // filed again (a retry): left exactly as it was
  const other = await writeMaster({ fellowTracks: [track("fellow-audio", "fellow", 48000, [{ length: 100, file: await stage(dir, "g", Array(100).fill(0.9)) }])], scholarTracks: [], chunkFile: (_t, c) => c.file, outFile: path.join(dir, "m2.wav") });
  await assert.rejects(file({ files: [{ src: path.join(dir, "m2.wav"), name: names.archival(1), sha512: other.sha512 }] }), /already in the archive with different contents/);

  // The LSP's word is filed beside it as a new version; a later word replaces it in a newer one.
  const c1 = await fileConfirmation({ root, names, stageDir, confirmation: { status: "needs_attention", note: "Side A hum", lsp: { name: "Ana Ortiz" } } });
  assert.equal(c1.version, "v2");
  assert.equal((await fileConfirmation({ root, names, stageDir, confirmation: { status: "needs_attention", note: "Side A hum", lsp: { name: "Ana Ortiz" } } })).already, true);
  const c2 = await fileConfirmation({ root, names, stageDir, confirmation: { status: "confirmed", lsp: { name: "Ana Ortiz" } } });
  assert.equal(c2.version, "v3");
  const inv = await readInventory(path.join(root, "sondage-archive/2027-alvarez-maria"));
  const lspIn = (v) => Object.values(inv.versions[v].state).flat().filter((l) => l.endsWith(names.lsp)).length;
  assert.deepEqual([lspIn("v1"), lspIn("v2"), lspIn("v3")], [0, 1, 1]);
});

test("tracks are sorted into sides; one from before sides counts as Side A", () => {
  const t = (id, role, kind, side, n = 1) => ({ id, role, kind, info: side ? { side } : {}, chunks: Array(n).fill({}) });
  const sides = groupSides({
    a: t("fellow-audio", "fellow", "audio", 1),
    b: t("historian-audio", "historian", "audio", 1),
    c: t("fellow-video", "fellow", "video", 1),
    d: t("call-video-1", "historian", "video", 1),
    e: t("fellow-audio-2", "fellow", "audio", 2),
    f: t("historian-audio-2", "historian", "audio", 2),
    g: t("call-video-3", "historian", "video", 2),
    h: t("call-video-2", "historian", "video", 2),
    i: t("fellow-audio-old", "fellow", "audio", null),
    j: t("fellow-video-2", "fellow", "video", 2, 0), // nothing recorded: left out
  });
  assert.deepEqual(sides.map((s) => s.side), [1, 2]);
  assert.deepEqual(sides[0].fellowAudio.map((x) => x.id), ["fellow-audio", "fellow-audio-old"]);
  assert.deepEqual(sides[0].scholarVideo.map((x) => x.id), ["call-video-1"]);
  assert.deepEqual(sides[1].scholarVideo.map((x) => x.id), ["call-video-2", "call-video-3"]);
  assert.equal(sides[1].fellowVideo.length, 0);
});

test("a video's pieces are joined back into one file, with its SHA-512", async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "sitting-"));
  const parts = [];
  for (const [i, text] of ["head", "middle", "end"].entries()) {
    parts.push(path.join(dir, `p${i}`));
    await fsp.writeFile(parts[i], text);
  }
  const out = path.join(dir, "v.webm");
  const j = await joinChunks(parts, out);
  assert.equal(await fsp.readFile(out, "utf8"), "headmiddleend");
  assert.equal(j.bytes, 13);
  assert.equal(j.sha512, await sha512File(out));
});

test("the record covers both sides, archival and record-ready, and how it ended", () => {
  const m = (secs, sha) => ({ durationSeconds: secs, sha512: sha, sampleRate: 48000, hasScholar: true, scholarResampledFrom: null, channels: 2 });
  const r = sittingRecord({
    seasonKey: "2027-alvarez-maria", label: "kinship", type: "season_episode", episode: "kinship", sideMinutes: 22, endedReason: "paused_too_long",
    startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:50:00Z",
    sides: [
      { side: 1, archivalName: "raw/a.wav", master: m(1320, "aa"), readyName: "ra.wav", ready: { sha512: "ra", sampleRate: 44100, gainDb: 3 }, startedAt: "2027-02-02T19:00:00Z", endedAt: "2027-02-02T19:22:00Z" },
      { side: 2, archivalName: "raw/b.wav", master: m(1300, "bb"), readyName: "rb.wav", ready: { sha512: "rb", sampleRate: 44100, gainDb: 2 }, startedAt: "2027-02-02T19:27:00Z", endedAt: "2027-02-02T19:48:40Z" },
    ],
  });
  assert.equal(r.duration_seconds, 2620);
  assert.equal(r.type, "Season episode");
  assert.match(r.format, /2 sides of up to 22 minutes/);
  assert.deepEqual(r.sides.map((s) => [s.side, s.archival.file, s.archival.sha512, s.record_ready.file]), [["Side A", "raw/a.wav", "aa", "ra.wav"], ["Side B", "raw/b.wav", "bb", "rb.wav"]]);
  assert.equal(r.sides[0].record_ready.sample_rate, 44100);
  assert.equal(r.ended.unfinished, true);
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
