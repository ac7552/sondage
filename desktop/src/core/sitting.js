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
import { SincResampler } from "./resample.js";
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

// The kinds of recording (every one 44 minutes, 22 a side, the same to accession).
// A Season's six episodes are named for the Six Frames.
export const FRAMES = ["habitus", "formation", "vocation", "avocation", "kinship", "contemplation"];
export const TYPES = { voice_capsule: "Voice Capsule", season_episode: "Season episode", private_addendum: "Private addendum" };

// The recording's label in its file names and folder: voice-capsule-01, formation,
// addendum-03. (Stephen: a Season episode is named for its frame; the numbering of
// Voice Capsules and addenda is our recommendation.)
export function recordingLabel({ type, number = 1, episode }) {
  if (type === "season_episode") {
    if (!FRAMES.includes(episode)) throw new Error(`Not one of the Six Frames: ${episode}`);
    return episode;
  }
  if (type === "private_addendum") return `addendum-${pad2(number)}`;
  if (type === "voice_capsule" || !type) return `voice-capsule-${pad2(number)}`;
  throw new Error(`Not a kind of recording: ${type}`);
}

// {season-key}_{label}_{what}_{date}.{ext}, lowercase, hyphens and underscores.
// Each side is kept twice: the archival file (AIP: raw, one voice per channel) in raw/,
// and the record-ready file (DIP: both voices centred, 44.1 kHz) that everyone works
// from. ("archival" and "record-ready" are our recommendation; Stephen will settle the
// words once he knows what the vendors need.)
export function sittingNames({ seasonKey, label, sitting, date }) {
  if (!SEASON_KEY.test(seasonKey || "")) {
    throw new Error("The Season isn't set up yet (the Speaker's names and Convocation year). Please call your Scholar.");
  }
  const lab = label || recordingLabel({ type: "voice_capsule", number: sitting || 1 });
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(lab)) throw new Error(`Not a recording label: ${lab}`);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDate(date);
  const base = `${seasonKey}_${lab}`;
  return {
    // The Season's archive is an OCFL object; each recording is filed as a new version
    // under this logical folder (on disk: sondage-archive/{season}/v{n}/content/...).
    storage: "sondage-archive",
    object: seasonKey,
    label: lab,
    logical: `03-sittings/${lab}`,
    record: `${base}_sitting-record_${day}.json`,
    premis: `${base}_premis_${day}.xml`,
    lsp: `${base}_lsp-confirmation_${day}.json`,
    archival: (side) => `raw/${base}_archival-side-${sideLetter(side)}_${day}.wav`,
    recordReady: (side) => `${base}_record-ready-side-${sideLetter(side)}_${day}.wav`,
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
// mono: a recording the Speaker made alone (a private addendum) has one channel.
export async function writeMaster({ fellowTracks, scholarTracks, chunkFile, outFile, mono = false }) {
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
  const right = scholarRate === rate ? rightRaw : new SincResampler(rightRaw, scholarRate, rate);

  const hash = crypto.createHash("sha512");
  const tmp = `${outFile}.partial`;
  const fh = await fsp.open(tmp, "w");
  try {
    const channels = mono ? 1 : 2;
    const header = wavHeader({ sampleRate: rate, channels, dataBytes: total * 4 * channels });
    hash.update(header);
    await fh.write(header);
    const BLOCK = 48000; // about a second at a time
    for (let done = 0; done < total; done += BLOCK) {
      const n = Math.min(BLOCK, total - done);
      const [l, r] = await Promise.all([left.read(n), mono ? null : right.read(n)]);
      let frame = l;
      if (!mono) {
        frame = new Float32Array(n * 2);
        for (let i = 0; i < n; i++) {
          frame[2 * i] = l[i];
          frame[2 * i + 1] = r[i];
        }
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
    channels: mono ? 1 : 2,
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
  format: `WAV, 32-bit float, uncompressed, ${master.channels === 1 ? "one channel" : "two channels"}`,
  sample_rate: master.sampleRate,
  ...(master.scholarResampledFrom ? { note: `The Scholar's channel was converted from ${master.scholarResampledFrom} Hz to match; the Speaker's channel is unaltered.` } : {}),
});

export const ENDED = {
  completed: "Both sides were recorded.",
  paused_too_long: "Recording was paused for more than ten minutes, so the cassette was ended there. It is kept as an unfinished cassette.",
  ended_early: "The Speaker ended the cassette before the time ran out.",
};

// The record of one recording: what it is, start and end times, durations and the
// SHA-512 of every file. It says which channel is which, so a reader decades from now
// knows whose voice is on the left.
// sides: [{ side, startedAt, endedAt, archivalName, master, readyName, ready }]
export function sittingRecord({ seasonKey, label, type = "voice_capsule", episode = null, number = null, startedAt, endedAt, sides, sideMinutes, endedReason = "completed", solo = false }) {
  const hasScholar = sides.some((s) => s.master.hasScholar);
  return {
    season_key: seasonKey,
    recording: label,
    type: TYPES[type] || type,
    ...(episode ? { episode } : {}),
    ...(number ? { number: Number(number) } : {}),
    started_at: new Date(startedAt).toISOString(),
    ended_at: new Date(endedAt).toISOString(),
    duration_seconds: +sides.reduce((n, s) => n + s.master.durationSeconds, 0).toFixed(3),
    format: `${sides.length === 1 ? "One side" : `${sides.length} sides`}${sideMinutes ? ` of up to ${sideMinutes} minutes` : ""}, like a cassette`,
    ended: { reason: endedReason, what_happened: ENDED[endedReason] || endedReason, unfinished: endedReason === "paused_too_long" },
    channels: solo
      ? { "1": "Speaker (recorded alone; no Scholar on this recording)" }
      : { "1 (left)": "Speaker", "2 (right)": hasScholar ? "Certified Legacy Scholar" : "Certified Legacy Scholar (nothing was received)" },
    sides: sides.map((s) => ({
      side: SIDE_NAMES[s.side] || `Side ${s.side}`,
      started_at: s.startedAt ? new Date(s.startedAt).toISOString() : null,
      ended_at: s.endedAt ? new Date(s.endedAt).toISOString() : null,
      duration_seconds: s.master.durationSeconds,
      archival: {
        file: s.archivalName,
        what: "Exactly as recorded: each voice on its own channel, nothing processed. Keep forever; never send.",
        sha512: s.master.sha512,
        audio: audioFacts(s.master),
      },
      ...(s.ready ? {
        record_ready: {
          file: s.readyName,
          what: `Both voices centred, raised so the loudest moment is -1 dBFS, converted to ${s.ready.sampleRate} Hz 24-bit. Everyone works from this one.`,
          sha512: s.ready.sha512,
          sample_rate: s.ready.sampleRate,
          bits: 24,
          gain_db: s.ready.gainDb,
        },
      } : {}),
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
    const r = await addVersion(storage, names.object, entries, { message: `${names.label} filed`, user: { name: "Sondage desktop app" } });
    filedIn = r.version;
  }
  const check = await verifyObject(path.join(storage, names.object));
  if (!check.ok) throw new Error(`The archive didn't check out after filing: ${check.problems[0]}`);
  const now = await locate(storage, names.object, names.logical);
  const byName = Object.fromEntries(now.files.map((f) => [f.name, f.path]));
  return { dir: now.dir, version: filedIn, files: byName, record: byName[names.record], premis: byName[names.premis] };
}

export const ABOUT = "00-about-this-archive/about-this-archive.txt";

// Files the LSP's confirmation of a recording as a new version beside it. confirmation:
// { status: "confirmed" | "needs_attention", lsp: { name, certification_number }, note, at }
export async function fileConfirmation({ root, names, confirmation, stageDir }) {
  const storage = path.join(root, names.storage);
  const found = await locate(storage, names.object, names.logical);
  if (!found) throw new Error(`The recording ${names.label} isn't in this archive.`);
  const logical = `${names.logical}/${names.lsp}`;
  const text = JSON.stringify({ recording: names.label, ...confirmation }, null, 2) + "\n";
  const sha = crypto.createHash("sha512").update(text).digest("hex");
  const held = headState(await readInventory(path.join(storage, names.object)));
  if (held.get(logical) === sha) return { version: null, already: true };
  await fsp.mkdir(stageDir, { recursive: true });
  const tmp = path.join(stageDir, names.lsp);
  await fsp.writeFile(tmp, text);
  const r = await addVersion(storage, names.object, [{ src: tmp, logical, sha512: sha }], { replace: true, message: `${names.label}: LSP ${confirmation.status === "confirmed" ? "confirmed" : "asked for attention"}`, user: { name: confirmation.lsp?.name || "Licensed Sound Professional" } });
  await fsp.rm(tmp, { force: true });
  const check = await verifyObject(path.join(storage, names.object));
  if (!check.ok) throw new Error(`The archive didn't check out after filing: ${check.problems[0]}`);
  return { version: r.version };
}
