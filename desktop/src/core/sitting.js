// Sondage Resounder, first version: naming, filing and building a Sitting's files.
//
// A Sitting is made like a C-46 cassette (or one LP): Side A, a short pause, Side B,
// each up to 22 minutes. When it ends, the Senior Fellow's computer holds each
// person's raw audio and both cameras (see capsule.js: RecordingSession stages every
// 10-second chunk as it arrives). This turns them into the files of Stephen's
// "Naming and Filing Prototype", one master per side:
//
//   vault/sondage-archive/{season-key}/v1/content/03-sittings/sitting-{nn}/
//     {season-key}_sitting-{nn}_master-side-a_{date}.wav
//     {season-key}_sitting-{nn}_master-side-b_{date}.wav
//     {season-key}_sitting-{nn}_video-senior-fellow-side-a_{date}.webm   (and -side-b)
//     {season-key}_sitting-{nn}_video-scholar-side-a_{date}.webm         (and -side-b)
//     {season-key}_sitting-{nn}_sitting-record_{date}.json
//
// Folder names, the record name and the pattern are his. The "-side-a" and video
// roles are ours, to be confirmed with him; please don't invent others here.
// Each master is one 32-bit float WAV with two channels: the Senior Fellow on the
// first (left), the Scholar on the second (right), so each voice stays separate
// and unprocessed. The record holds start and end times, durations and SHA-512
// digests for every file.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { wavHeader } from "./wav.js";
import { readInventory, addVersion, headState, verifyObject, locate } from "./ocfl.js";

// ---------------------------------------------------------------- names

const SEASON_KEY = /^\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function pad2(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > 99) throw new Error(`Sitting number must be 1 to 99, not ${n}`);
  return String(v).padStart(2, "0");
}

// The Sitting's date in the Senior Fellow's own time zone, as YYYY-MM-DD.
export function localDate(when) {
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) throw new Error(`Not a date: ${when}`);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const sideLetter = (side) => {
  const n = Number(side);
  if (!Number.isInteger(n) || n < 1 || n > 26) throw new Error(`Not a side: ${side}`);
  return String.fromCharCode(96 + n); // 1 → a, 2 → b
};

// {season-key}_{record-type}-{nn}_{role}_{date}.{ext}
export function sittingNames({ seasonKey, sitting, date }) {
  if (!SEASON_KEY.test(seasonKey || "")) {
    throw new Error("The Season isn't set up yet (the Senior Fellow's names and Convocation year). Please call Sondage.");
  }
  const nn = pad2(sitting);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDate(date);
  const base = `${seasonKey}_sitting-${nn}`;
  return {
    // The Season's archive is an OCFL object; each Sitting is filed as a new version
    // under this logical folder (on disk: sondage-archive/{season}/v{n}/content/...).
    storage: "sondage-archive",
    object: seasonKey,
    logical: `03-sittings/sitting-${nn}`,
    record: `${base}_sitting-record_${day}.json`,
    premis: `${base}_premis_${day}.xml`,
    master: (side) => `${base}_master-side-${sideLetter(side)}_${day}.wav`,
    // who: "senior-fellow" or "scholar". A side recorded in two goes (a dropped call,
    // a restart) has two video files: -side-a, then -side-a-2.
    video: (side, who, part = 1) => {
      if (!["senior-fellow", "scholar"].includes(who)) throw new Error(`Not a person: ${who}`);
      return `${base}_video-${who}-side-${sideLetter(side)}${part > 1 ? `-${part}` : ""}_${day}.webm`;
    },
  };
}

// ---------------------------------------------------------------- reading staged audio

// Reads one person's audio, segment after segment, as a single stream of samples.
// Past the end it returns silence, so a shorter track lines up with a longer one.
class TrackReader {
  constructor(files) {
    this.files = files;
    this.index = 0;
    this.pending = new Float32Array(0);
  }

  async #more() {
    while (this.index < this.files.length) {
      const buf = await fsp.readFile(this.files[this.index++]);
      if (buf.length % 4) throw new Error(`A recorded piece has a broken length: ${this.files[this.index - 1]}`);
      if (buf.length) return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
    }
    return null;
  }

  async read(n) {
    const out = new Float32Array(n);
    let filled = 0;
    while (filled < n) {
      if (this.pending.length === 0) {
        const next = await this.#more();
        if (!next) break; // the rest stays silent
        this.pending = next;
      }
      const take = Math.min(n - filled, this.pending.length);
      out.set(this.pending.subarray(0, take), filled);
      this.pending = this.pending.subarray(take);
      filled += take;
    }
    return out;
  }
}

// Only used if the two computers recorded at different rates (normally both are
// 48,000 Hz). Linear interpolation of the Scholar's track to the Senior Fellow's
// rate; the Senior Fellow's own track is never altered. The record says so.
class LinearResampler {
  constructor(reader, fromRate, toRate) {
    this.reader = reader;
    this.step = fromRate / toRate;
    this.pos = 0; // position in the source, relative to buf[0]
    this.buf = new Float32Array(0);
  }

  async read(n) {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const need = Math.floor(this.pos) + 2;
      if (need > this.buf.length) {
        const keep = this.buf.subarray(Math.floor(this.pos));
        const more = await this.reader.read(Math.max(4096, need - this.buf.length));
        const merged = new Float32Array(keep.length + more.length);
        merged.set(keep);
        merged.set(more, keep.length);
        this.pos -= Math.floor(this.pos);
        this.buf = merged;
      }
      const j = Math.floor(this.pos);
      const f = this.pos - j;
      out[i] = this.buf[j] * (1 - f) + this.buf[j + 1] * f;
      this.pos += this.step;
    }
    return out;
  }
}

// ---------------------------------------------------------------- the master

const segmentOf = (id) => Number((id.match(/-(\d+)$/) || [0, 1])[1]);
const bySegment = (a, b) => segmentOf(a.id) - segmentOf(b.id);

// tracks: what RecordingSession staged. Picks each person's audio segments in order.
export function audioSegments(tracks, role) {
  return Object.values(tracks)
    .filter((t) => t.role === role && t.kind === "audio" && t.chunks.length > 0)
    .sort(bySegment);
}

// The staged tracks, side by side. A track says which side it belongs to (info.side);
// one from before sides existed counts as Side A.
// Returns [{ side, fellowAudio, scholarAudio, fellowVideo, scholarVideo }], Side A first.
export function groupSides(tracks) {
  const sides = new Map();
  for (const t of Object.values(tracks)) {
    if (!t.chunks.length) continue;
    const side = Number(t.info?.side) || 1;
    if (!sides.has(side)) sides.set(side, { side, fellowAudio: [], scholarAudio: [], fellowVideo: [], scholarVideo: [] });
    const g = sides.get(side);
    const who = t.role === "fellow" ? "fellow" : "scholar";
    g[`${who}${t.kind === "audio" ? "Audio" : "Video"}`].push(t);
  }
  for (const g of sides.values()) for (const k of ["fellowAudio", "scholarAudio", "fellowVideo", "scholarVideo"]) g[k].sort(bySegment);
  return [...sides.values()].sort((a, b) => a.side - b.side);
}

// Joins one recorder's staged video pieces back into the single file it made.
// (A browser recorder's pieces are consecutive parts of one WebM file.)
export async function joinChunks(files, outFile) {
  const hash = crypto.createHash("sha512");
  const tmp = `${outFile}.partial`;
  const fh = await fsp.open(tmp, "w");
  let bytes = 0;
  try {
    for (const f of files) {
      const buf = await fsp.readFile(f);
      hash.update(buf);
      await fh.write(buf);
      bytes += buf.length;
    }
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, outFile);
  return { sha512: hash.digest("hex"), bytes };
}

// Writes the two-channel master to `outFile` and returns its facts.
// chunkFile(track, chunk) gives the staged file for a chunk.
export async function writeMaster({ fellowTracks, scholarTracks, chunkFile, outFile }) {
  if (!fellowTracks.length) throw new Error("Nothing was recorded on this computer.");
  const rate = fellowTracks[0].info.sampleRate;
  if (fellowTracks.some((t) => t.info.sampleRate !== rate)) throw new Error("The Senior Fellow's recording changed sample rate part-way through.");
  const scholarRate = scholarTracks[0]?.info.sampleRate || rate;
  if (scholarTracks.some((t) => t.info.sampleRate !== scholarRate)) throw new Error("The Scholar's recording changed sample rate part-way through.");

  const frames = (ts) => ts.reduce((n, t) => n + t.chunks.reduce((m, c) => m + c.sampleCount, 0), 0);
  const fellowFrames = frames(fellowTracks);
  const scholarFrames = Math.round((frames(scholarTracks) * rate) / scholarRate);
  const total = Math.max(fellowFrames, scholarFrames);
  const files = (ts) => ts.flatMap((t) => t.chunks.map((c) => chunkFile(t, c)));

  const left = new TrackReader(files(fellowTracks));
  const rightRaw = new TrackReader(files(scholarTracks));
  const right = scholarRate === rate ? rightRaw : new LinearResampler(rightRaw, scholarRate, rate);

  const hash = crypto.createHash("sha512");
  const tmp = `${outFile}.partial`;
  const fh = await fsp.open(tmp, "w");
  try {
    const header = wavHeader({ sampleRate: rate, channels: 2, dataBytes: total * 8 });
    hash.update(header);
    await fh.write(header);
    const BLOCK = 48000; // about a second at a time
    for (let done = 0; done < total; done += BLOCK) {
      const n = Math.min(BLOCK, total - done);
      const [l, r] = await Promise.all([left.read(n), right.read(n)]);
      const frame = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        frame[2 * i] = l[i];
        frame[2 * i + 1] = r[i];
      }
      const bytes = Buffer.from(frame.buffer);
      hash.update(bytes);
      await fh.write(bytes);
    }
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, outFile);
  return {
    sha512: hash.digest("hex"),
    sampleRate: rate,
    frames: total,
    durationSeconds: +(total / rate).toFixed(3),
    scholarResampledFrom: scholarRate === rate ? null : scholarRate,
    hasScholar: scholarTracks.length > 0,
  };
}

export async function sha512File(file) {
  const h = crypto.createHash("sha512");
  for await (const part of fs.createReadStream(file)) h.update(part);
  return h.digest("hex");
}

// ---------------------------------------------------------------- the record

const SIDE_NAMES = ["", "Side A", "Side B", "Side C", "Side D"];
const audioFacts = (master) => ({
  format: "WAV, 32-bit float, uncompressed",
  sample_rate: master.sampleRate,
  ...(master.scholarResampledFrom ? { note: `The Scholar's channel was converted from ${master.scholarResampledFrom} Hz to match; the Senior Fellow's channel is unaltered.` } : {}),
});

// Stephen's Sitting record: start and end times, durations, SHA-512 of every file.
// It also says which channel is which, so a reader decades from now knows whose
// voice is on the left.
// sides: [{ side, startedAt, endedAt, masterName, master, videos: [{ name, who, sha512, bytes, mimeType, source }] }]
export function sittingRecord({ seasonKey, sitting, startedAt, endedAt, sides, sideMinutes }) {
  const hasScholar = sides.some((s) => s.master.hasScholar);
  return {
    season_key: seasonKey,
    sitting: Number(sitting),
    started_at: new Date(startedAt).toISOString(),
    ended_at: new Date(endedAt).toISOString(),
    duration_seconds: +sides.reduce((n, s) => n + s.master.durationSeconds, 0).toFixed(3),
    format: `${sides.length === 1 ? "One side" : `${sides.length} sides`}${sideMinutes ? ` of up to ${sideMinutes} minutes` : ""}, with a pause between, like a cassette`,
    channels: {
      "1 (left)": "Senior Fellow",
      "2 (right)": hasScholar ? "Certified Legacy Scholar" : "Certified Legacy Scholar (nothing was received)",
    },
    sides: sides.map((s) => ({
      side: SIDE_NAMES[s.side] || `Side ${s.side}`,
      master_file: s.masterName,
      started_at: s.startedAt ? new Date(s.startedAt).toISOString() : null,
      ended_at: s.endedAt ? new Date(s.endedAt).toISOString() : null,
      duration_seconds: s.master.durationSeconds,
      sha512: s.master.sha512,
      audio: audioFacts(s.master),
      video: (s.videos || []).map((v) => ({
        file: v.name,
        who: v.who === "senior-fellow" ? "Senior Fellow" : "Certified Legacy Scholar",
        how: v.source === "call" ? "As seen on the Senior Fellow's screen during the call (compressed by the call)" : "Recorded from the camera on this computer (compressed)",
        format: v.mimeType || "video/webm",
        bytes: v.bytes,
        sha512: v.sha512,
      })),
    })),
  };
}

// ---------------------------------------------------------------- filing

// Files a Sitting in the Senior Fellow's archive as a new OCFL version: its files, its
// Sitting record and its preservation record (premisFor(placed) builds the XML once the
// archive version is known), and, in the archive's first version, the guide to reading
// it. Never overwrites anything already kept. files: [{ src, name, sha512, ... }].
// Returns { dir, version, files: { name: path }, record, premis }.
export async function fileSitting({ root, names, files, record, premisFor, about, stageDir }) {
  const storage = path.join(root, names.storage);
  const recordText = JSON.stringify(record, null, 2) + "\n";
  const recordTmp = path.join(stageDir, names.record);
  await fsp.writeFile(recordTmp, recordText);
  const entries = [...files.map((f) => ({ src: f.src, logical: `${names.logical}/${f.name}`, sha512: f.sha512 })),
    { src: recordTmp, logical: `${names.logical}/${names.record}`, sha512: await sha512File(recordTmp) }];
  const before = await readInventory(path.join(storage, names.object));
  const head = before ? Number(before.head.slice(1)) : 0;
  const version = `v${head + 1}`;
  // The preservation record names the version it goes in, so it's made last.
  const premisTmp = path.join(stageDir, names.premis);
  await fsp.writeFile(premisTmp, premisFor({ version }));
  entries.push({ src: premisTmp, logical: `${names.logical}/${names.premis}`, sha512: await sha512File(premisTmp) });
  if (about && !headState(before).has(ABOUT)) {
    const aboutTmp = path.join(stageDir, "about-this-archive.txt");
    await fsp.writeFile(aboutTmp, about);
    entries.push({ src: aboutTmp, logical: ABOUT, sha512: await sha512File(aboutTmp) });
  }
  // A Sitting already filed (a retry after the computer stopped) is left exactly as it
  // was, provided its recordings are the same ones.
  const held = headState(before);
  const filed = await locate(storage, names.object, names.logical);
  let filedIn;
  if (filed) {
    for (const f of files) {
      const was = held.get(`${names.logical}/${f.name}`);
      if (was && was !== f.sha512) throw new Error(`${f.name} is already in the archive with different contents. Nothing was overwritten. Please call Sondage.`);
    }
    filedIn = before.head;
  } else {
    const r = await addVersion(storage, names.object, entries, { message: `Sitting ${names.logical.split("-").pop()} filed`, user: { name: "Sondage desktop app" } });
    filedIn = r.version;
  }
  const check = await verifyObject(path.join(storage, names.object));
  if (!check.ok) throw new Error(`The archive didn't check out after filing: ${check.problems[0]}`);
  const now = await locate(storage, names.object, names.logical);
  const byName = Object.fromEntries(now.files.map((f) => [f.name, f.path]));
  return { dir: now.dir, version: filedIn, files: byName, record: byName[names.record], premis: byName[names.premis] };
}

export const ABOUT = "00-about-this-archive/about-this-archive.txt";
