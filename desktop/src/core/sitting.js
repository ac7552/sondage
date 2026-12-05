// Sondage Studio: naming, writing and filing a recording (one cassette).
//
// Every recording is one cassette: 44 minutes, two sides of 22. When it stops, the
// Speaker's computer holds each person's raw audio, staged in 10-second pieces as it
// arrived (capsule.js). This turns each side into two Broadcast WAVE files, 24-bit at
// 48 kHz: the raw recording (the Speaker left, the CLS right, nothing processed; one
// channel for a Solo addendum) and the working mix (both voices centred). Then it files
// them, following Stephen's response of Dec 2, 2026 and the Sondage Archive Technical
// Specification of Dec 1, 2026:
//
//   sondage-archive/
//     sip/   the recording being filed, as a BagIt bag (never copied to a cloud)
//     aip/   OCFL 1.1 storage root, three objects, one version per recording:
//       2027-ruiz-eleanor_capsule/   Voice Capsules
//       2027-ruiz-eleanor_season/    the Season's chapters
//       2027-ruiz-eleanor_solo/      Solo addenda
//         v1/content/
//           01-documentation/  technical manifest (PDF, from the CLS), Sondage manifest
//           02-audio/          raw and mix, each side
//           03-records/        sitting record, metadata, audio report, PREMIS
//
// Every file name has eight parts:
//   {year}-{surname}-{given}_{type}[-{episode}]_sitting-{nn}_{role}[-{side}]_{date}.{ext}
//   2027-ruiz-eleanor_capsule_sitting-01_raw-side-a_2027-02-02.wav
// The year is the year of the first Sitting in that object; the date is the day the
// Sitting began, in the Speaker's time zone.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { bwfHeader, toPcm24 } from "./wav.js";
import { SincResampler } from "./resample.js";
import { readInventory, addVersion, headState, verifyObject, locate, ensureStorageRoot } from "./ocfl.js";

// ---------------------------------------------------------------- names

export const RATE = 48000; // everything is kept at 48 kHz
export const FRAMES = ["habitus", "formation", "vocation", "avocation", "kinship", "contemplation"];
export const TYPES = { capsule: "Voice Capsule", season: "Season", solo: "Solo addendum" };
// Older names for the same kinds, as the server or an older app may send them.
const TYPE_ALIASES = { voice_capsule: "capsule", season_episode: "season", private_addendum: "solo", addendum: "solo" };
export const normalType = (t) => TYPE_ALIASES[t] || t || "capsule";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function pad2(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > 99) throw new Error(`Sitting number must be 1 to 99, not ${n}`);
  return String(v).padStart(2, "0");
}

// The day in the Speaker's own time zone (this computer's), as YYYY-MM-DD.
export function localDate(when) {
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) throw new Error(`Not a date: ${when}`);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const localTime = (when) => {
  const d = new Date(when);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
};

export const sideLetter = (side) => {
  const n = Number(side);
  if (!Number.isInteger(n) || n < 1 || n > 26) throw new Error(`Not a side: ${side}`);
  return String.fromCharCode(96 + n); // 1 → a, 2 → b
};

// "ruiz-eleanor" from the Speaker's names (or from an older Season key "2027-ruiz-eleanor").
export function personSlug({ surname, given, seasonKey } = {}) {
  const fold = (x) => String(x || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const slug = surname || given ? `${fold(surname)}-${fold(given)}` : String(seasonKey || "").replace(/^\d{4}-/, "");
  if (!SLUG.test(slug)) throw new Error("The Speaker's names aren't set up yet. Please ask your Legacy Scholar.");
  return slug;
}

// The object's folder name in aip/: {year}-{surname}-{given}_{type}.
// The year is that of the object's first Sitting: an existing object keeps its year.
export async function objectId({ aipRoot, person, type, date }) {
  type = normalType(type);
  if (!TYPES[type]) throw new Error(`Not a kind of recording: ${type}`);
  const suffix = `-${person}_${type}`;
  try {
    const found = (await fsp.readdir(aipRoot)).filter((d) => /^\d{4}-/.test(d) && d.endsWith(suffix)).sort()[0];
    if (found) return found;
  } catch {}
  return `${(/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDate(date)).slice(0, 4)}${suffix}`;
}

// Every name for one Sitting. object: from objectId(). episode: a Season chapter's frame.
export function sittingNames({ object, type, episode = null, sitting, date }) {
  type = normalType(type);
  const [, year, person] = object.match(/^(\d{4})-(.+)_[a-z]+$/) || [];
  if (!year) throw new Error(`Not an object name: ${object}`);
  if (type === "season" && !FRAMES.includes(episode)) throw new Error(`Not one of the Six Frames: ${episode}`);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDate(date);
  const nn = pad2(sitting);
  const base = `${year}-${person}_${type}${type === "season" ? `-${episode}` : ""}_sitting-${nn}`;
  const n = (role, ext) => `${base}_${role}_${day}.${ext}`;
  return {
    storage: "sondage-archive",
    aip: "sondage-archive/aip",
    sip: "sondage-archive/sip",
    object,
    type,
    sitting: Number(sitting),
    label: `${TYPES[type]}${type === "season" ? ` · ${episode[0].toUpperCase()}${episode.slice(1)}` : ""}, Sitting ${nn}`,
    base,
    date: day,
    raw: (side) => `02-audio/${n(`raw-side-${sideLetter(side)}`, "wav")}`,
    mix: (side) => `02-audio/${n(`mix-side-${sideLetter(side)}`, "wav")}`,
    record: `03-records/${n("sitting-record", "json")}`,
    metadata: `03-records/${n("metadata", "json")}`,
    report: `03-records/${n("audio-report", "json")}`,
    premis: `03-records/${n("premis", "xml")}`,
    technicalManifest: `01-documentation/${n("technical-manifest", "pdf")}`,
    sondageManifest: `01-documentation/${n("sondage-manifest", "txt")}`,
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

// ---------------------------------------------------------------- the two files of a side

const segmentOf = (id) => Number((id.match(/-(\d+)$/) || [0, 1])[1]);
const bySegment = (a, b) => segmentOf(a.id) - segmentOf(b.id);

// tracks: what RecordingSession staged. Picks each person's audio segments in order.
export function audioSegments(tracks, role) {
  return Object.values(tracks)
    .filter((t) => t.role === role && t.kind === "audio" && t.chunks.length > 0)
    .sort(bySegment);
}

// The staged tracks, side by side. A track says which side it belongs to (info.side).
// Returns [{ side, fellowAudio, scholarAudio }], Side A first.
export function groupSides(tracks) {
  const sides = new Map();
  for (const t of Object.values(tracks)) {
    if (!t.chunks.length || t.kind !== "audio") continue;
    const side = Number(t.info?.side) || 1;
    if (!sides.has(side)) sides.set(side, { side, fellowAudio: [], scholarAudio: [] });
    sides.get(side)[t.role === "fellow" ? "fellowAudio" : "scholarAudio"].push(t);
  }
  for (const g of sides.values()) for (const k of ["fellowAudio", "scholarAudio"]) g[k].sort(bySegment);
  return [...sides.values()].sort((a, b) => a.side - b.side);
}

const MAX_GAIN_DB = 24; // the mix never lifts near-silence into hiss

// Writes one side's raw file and working mix (Broadcast WAVE, 24-bit, 48 kHz).
// raw: each voice on its own channel (Speaker left, CLS right), not processed. If a
//   computer recorded at another rate, its voice is converted to 48 kHz (said in the record).
// mix: both voices in the centre of both channels, raised so the loudest moment is at
//   -1 dBFS (never more than 24 dB).
// chunkFile(track, chunk) gives the staged file for a chunk. solo: one channel, no CLS.
export async function writeSide({ fellowTracks, scholarTracks = [], chunkFile, rawFile, mixFile, solo = false, bext }) {
  if (!fellowTracks.length) throw new Error("Nothing was recorded on this computer.");
  const fellowRate = fellowTracks[0].info.sampleRate;
  if (fellowTracks.some((t) => t.info.sampleRate !== fellowRate)) throw new Error("The Speaker's recording changed sample rate part-way through.");
  const scholarRate = scholarTracks[0]?.info.sampleRate || RATE;
  if (scholarTracks.some((t) => t.info.sampleRate !== scholarRate)) throw new Error("The Scholar's recording changed sample rate part-way through.");
  if (solo) scholarTracks = [];

  const count = (ts) => ts.reduce((n, t) => n + t.chunks.reduce((m, c) => m + c.sampleCount, 0), 0);
  const total = Math.max(Math.round((count(fellowTracks) * RATE) / fellowRate), Math.round((count(scholarTracks) * RATE) / scholarRate));
  const files = (ts) => ts.flatMap((t) => t.chunks.map((c) => chunkFile(t, c)));
  const open = (ts, rate) => {
    const r = new TrackReader(files(ts));
    return rate === RATE ? r : new SincResampler(r, rate, RATE);
  };
  const channels = solo ? 1 : 2;
  const BLOCK = RATE; // a second at a time

  // Pass 1: the raw file, and the loudest moment of the two voices together.
  let peak = 0;
  let clipped = 0;
  const rawHash = crypto.createHash("sha512");
  {
    const L = open(fellowTracks, fellowRate);
    const R = solo ? null : open(scholarTracks, scholarRate);
    const tmp = `${rawFile}.partial`;
    await fsp.mkdir(path.dirname(rawFile), { recursive: true });
    const fh = await fsp.open(tmp, "w");
    try {
      const header = bwfHeader({ sampleRate: RATE, channels, frames: total, bext: { ...bext, description: bext.rawDescription } });
      rawHash.update(header);
      await fh.write(header);
      for (let done = 0; done < total; done += BLOCK) {
        const n = Math.min(BLOCK, total - done);
        const [l, r] = await Promise.all([L.read(n), R ? R.read(n) : null]);
        const frame = new Float32Array(n * channels);
        for (let i = 0; i < n; i++) {
          if (solo) frame[i] = l[i];
          else { frame[2 * i] = l[i]; frame[2 * i + 1] = r[i]; }
          const m = Math.abs(solo ? l[i] : l[i] + r[i]);
          if (m > peak) peak = m;
        }
        const out = Buffer.alloc(n * channels * 3);
        clipped += toPcm24(frame, out);
        rawHash.update(out);
        await fh.write(out);
      }
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fsp.rename(tmp, rawFile);
  }

  // Pass 2: the working mix.
  const gain = peak > 0 ? Math.min(10 ** (-1 / 20) / peak, 10 ** (MAX_GAIN_DB / 20)) : 1;
  const mixHash = crypto.createHash("sha512");
  {
    const L = open(fellowTracks, fellowRate);
    const R = solo ? null : open(scholarTracks, scholarRate);
    const tmp = `${mixFile}.partial`;
    const fh = await fsp.open(tmp, "w");
    try {
      const header = bwfHeader({ sampleRate: RATE, channels: 2, frames: total, bext: { ...bext, description: bext.mixDescription } });
      mixHash.update(header);
      await fh.write(header);
      for (let done = 0; done < total; done += BLOCK) {
        const n = Math.min(BLOCK, total - done);
        const [l, r] = await Promise.all([L.read(n), R ? R.read(n) : null]);
        const frame = new Float32Array(n * 2);
        for (let i = 0; i < n; i++) frame[2 * i] = frame[2 * i + 1] = (solo ? l[i] : l[i] + r[i]) * gain;
        const out = Buffer.alloc(n * 6);
        toPcm24(frame, out);
        mixHash.update(out);
        await fh.write(out);
      }
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fsp.rename(tmp, mixFile);
  }
  return {
    durationSeconds: +(total / RATE).toFixed(3),
    frames: total,
    raw: { sha512: rawHash.digest("hex"), bytes: (await fsp.stat(rawFile)).size, channels, clippedSamples: clipped },
    mix: { sha512: mixHash.digest("hex"), bytes: (await fsp.stat(mixFile)).size, gainDb: +(20 * Math.log10(gain)).toFixed(2) },
    capturedAt: { speaker: fellowRate, scholar: scholarTracks.length ? scholarRate : null },
    hasScholar: scholarTracks.length > 0,
  };
}

export async function sha512File(file) {
  const h = crypto.createHash("sha512");
  for await (const part of fs.createReadStream(file)) h.update(part);
  return h.digest("hex");
}

export const bextFor = ({ names, sideNumber, startedAt, people, solo }) => ({
  rawDescription: `${names.label}, Side ${sideLetter(sideNumber).toUpperCase()}. Raw: ${solo ? `${people.speaker}, recorded alone` : `left ${people.speaker} (Speaker), right ${people.cls} (CLS)`}. Not processed.`,
  mixDescription: `${names.label}, Side ${sideLetter(sideNumber).toUpperCase()}. Working mix: ${solo ? "the Speaker" : "both voices"} centred, peak -1 dBFS.`,
  originator: "Sondage Studio",
  reference: names.base.slice(0, 32),
  date: localDate(startedAt),
  time: localTime(startedAt),
  history: `A=PCM,F=48000,W=24,M=${solo ? "mono" : "stereo"},T=Sondage Studio; no processing`,
});

// ---------------------------------------------------------------- the record

const SIDE_NAMES = ["", "Side A", "Side B", "Side C", "Side D"];

export const ENDED = {
  completed: "The recorder stopped itself at the end of the cassette.",
  stopped_early: "The Speaker pressed Stop before the cassette ran out, and chose to file it.",
};

// The record of one recording: what it is, when, durations and the SHA-512 of every
// file. It says which channel is which, so a reader decades from now knows whose voice
// is on the left. sides: [{ side, startedAt, endedAt, raw, mix, facts }]
export function sittingRecord({ names, episode = null, startedAt, endedAt, sides, endedReason = "completed", solo = false, pauses = [] }) {
  const hasScholar = sides.some((s) => s.facts.hasScholar);
  const conv = sides.flatMap((s) => Object.entries(s.facts.capturedAt).filter(([, r]) => r && r !== RATE).map(([who, r]) => `${who === "speaker" ? "The Speaker's" : "The CLS's"} voice was captured at ${r} Hz and converted to 48 kHz.`));
  return {
    object: names.object,
    type: TYPES[names.type],
    ...(episode ? { episode } : {}),
    sitting: names.sitting,
    conducted: { started_at: new Date(startedAt).toISOString(), ended_at: new Date(endedAt).toISOString(), date_local: names.date },
    duration_seconds: +sides.reduce((n, s) => n + s.facts.durationSeconds, 0).toFixed(3),
    cassette: "44 minutes, two sides of 22",
    ended: { reason: endedReason, what_happened: ENDED[endedReason] || endedReason },
    pauses: pauses.map((p) => ({ side: SIDE_NAMES[p.side] || p.side, from: new Date(p.from).toISOString(), to: p.to ? new Date(p.to).toISOString() : null, how: p.how })),
    channels: solo
      ? { "1": "Speaker, recording alone (a Solo addendum)" }
      : { "1 (left)": "Speaker", "2 (right)": hasScholar ? "Certified Legacy Scholar" : "Certified Legacy Scholar (nothing was received)" },
    audio: { container: "Broadcast WAVE (bext version 1)", encoding: "PCM, 24-bit integer", sample_rate: RATE, ...(conv.length ? { notes: [...new Set(conv)] } : {}) },
    sides: sides.map((s) => ({
      side: SIDE_NAMES[s.side] || `Side ${s.side}`,
      started_at: s.startedAt ? new Date(s.startedAt).toISOString() : null,
      ended_at: s.endedAt ? new Date(s.endedAt).toISOString() : null,
      duration_seconds: s.facts.durationSeconds,
      raw: { file: s.raw, what: "Exactly as recorded, each voice on its own channel. Keep forever.", sha512: s.facts.raw.sha512, channels: s.facts.raw.channels, clipped_samples: s.facts.raw.clippedSamples },
      mix: { file: s.mix, what: `Both voices centred, raised ${s.facts.mix.gainDb} dB so the loudest moment is -1 dBFS. The working copy.`, sha512: s.facts.mix.sha512 },
    })),
  };
}

// ---------------------------------------------------------------- filing: SIP, then AIP

// The recording first goes into a BagIt bag in sip/ (RFC 8493), with a SHA-512 manifest.
// files: [{ src, logical }] (logical: "02-audio/…"). Returns the bag's folder.
export async function makeBag({ sipRoot, names, files, info = {} }) {
  const bag = path.join(sipRoot, names.base);
  await fsp.rm(bag, { recursive: true, force: true });
  await fsp.mkdir(path.join(bag, "data"), { recursive: true });
  const lines = [];
  let bytes = 0;
  for (const f of files) {
    const dest = path.join(bag, "data", f.logical);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.rename(f.src, dest).catch(async () => { await fsp.copyFile(f.src, dest); });
    const sha = f.sha512 && (await fsp.stat(dest)).size === f.bytes ? f.sha512 : await sha512File(dest);
    if (f.sha512 && sha !== f.sha512) throw new Error(`${path.basename(dest)} changed while it was staged.`);
    lines.push(`${sha}  data/${f.logical}`);
    bytes += (await fsp.stat(dest)).size;
  }
  await fsp.writeFile(path.join(bag, "bagit.txt"), "BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n");
  await fsp.writeFile(path.join(bag, "manifest-sha512.txt"), lines.join("\n") + "\n");
  const bagInfo = { "Source-Organization": "Sondage", "Bagging-Date": new Date().toISOString().slice(0, 10), "Payload-Oxum": `${bytes}.${files.length}`, "External-Identifier": names.base, ...info };
  await fsp.writeFile(path.join(bag, "bag-info.txt"), Object.entries(bagInfo).map(([k, v]) => `${k}: ${String(v).replace(/\n/g, " ")}`).join("\n") + "\n");
  const tagLines = [];
  for (const t of ["bagit.txt", "bag-info.txt", "manifest-sha512.txt"]) tagLines.push(`${await sha512File(path.join(bag, t))}  ${t}`);
  await fsp.writeFile(path.join(bag, "tagmanifest-sha512.txt"), tagLines.join("\n") + "\n");
  return bag;
}

// Checks a bag against its manifest. Returns the payload: [{ logical, path, sha512 }].
export async function checkBag(bag) {
  const out = [];
  for (const line of (await fsp.readFile(path.join(bag, "manifest-sha512.txt"), "utf8")).split("\n").filter(Boolean)) {
    const [sha, rel] = line.split(/\s+/, 2);
    const p = path.join(bag, rel);
    if ((await sha512File(p)) !== sha) throw new Error(`${rel} doesn't match its bag manifest.`);
    out.push({ logical: rel.replace(/^data\//, ""), path: p, sha512: sha });
  }
  return out;
}

// Puts a checked bag into the Speaker's archive as a new version of its object. A
// Sitting already there (a retry) is left as it is, provided it's the same recording.
// Returns { version, objectDir, files: { logical: path } }.
export async function ingestBag({ aipRoot, names, bag }) {
  const payload = await checkBag(bag);
  await ensureStorageRoot(aipRoot);
  const objectDir = path.join(aipRoot, names.object);
  const before = await readInventory(objectDir);
  const held = headState(before);
  let version;
  if (payload.every((f) => held.get(f.logical) === f.sha512)) {
    version = before.head;
  } else {
    for (const f of payload) {
      const was = held.get(f.logical);
      if (was && was !== f.sha512) throw new Error(`${path.basename(f.logical)} is already in the archive with different contents. Nothing was overwritten. Please call Sondage.`);
    }
    const r = await addVersion(aipRoot, names.object, payload.map((f) => ({ src: f.path, logical: f.logical, sha512: f.sha512 })), { message: `${names.label} filed`, user: { name: "Sondage Studio" } });
    version = r.version;
  }
  const check = await verifyObject(objectDir);
  if (!check.ok) throw new Error(`The archive didn't check out after filing: ${check.problems[0]}`);
  const inv = await readInventory(objectDir);
  const files = {};
  for (const [digest, logicals] of Object.entries(inv.versions[inv.head].state)) for (const l of logicals) files[l] = path.join(objectDir, inv.manifest[digest][0]);
  return { version, objectDir, files };
}

