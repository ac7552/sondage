// The record-ready file (the DIP) of each side, and the folder a vendor is given.
//
// The archival file keeps each person on their own channel (the Speaker left, the
// Scholar right), which is right for the archive but wrong for a record: each voice
// would come out of one speaker. So when a recording is filed, each side also gets a
// "record-ready" file: both voices in the centre, raised so the loudest moment sits at
// -1 dBFS, converted to 44.1 kHz (what vinyl cutting, cassette duplication and thumb
// drives all take) with a band-limited resampler, 24-bit stereo with TPDF dither.
// Nothing else is changed. The archival file is never sent.
//
// A vendor's folder holds only the record-ready files and an order sheet:
//   for-producers/for-producer-order-1042/
//     2027-ruiz-eleanor_formation_record-ready-side-a_2027-02-02.wav
//     2027-ruiz-eleanor_formation_record-ready-side-b_2027-02-02.wav
//     2027-ruiz-eleanor_formation_order-1042_2027-02-02.json   what's in it, with SHA-512s

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { parseWavHeader } from "./wav.js";
import { sha512File } from "./sitting.js";
import { SincResampler } from "./resample.js";

// What a vendor can make. (Stephen: no VHS. The thumb drive and bound transcript are
// add-ons the CLS chooses when booking.)
export const FORMATS = {
  vinyl: { name: "Vinyl record" },
  cassette: { name: "Cassette" },
  thumb_drive: { name: "Thumb drive" },
  bound_transcript: { name: "Bound transcript" },
};

export const READY_RATE = 44100;
const BLOCK_FRAMES = 65536;
const MAX_GAIN_DB = 24; // never lift near-silence into hiss

export function pcm24Header({ sampleRate, channels = 2, dataBytes }) {
  const b = Buffer.alloc(44);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(36 + dataBytes, 4);
  b.write("WAVE", 8, "ascii");
  b.write("fmt ", 12, "ascii");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * channels * 3, 28);
  b.writeUInt16LE(channels * 3, 32);
  b.writeUInt16LE(24, 34);
  b.write("data", 36, "ascii");
  b.writeUInt32LE(dataBytes, 40);
  return b;
}

// Reads an archival file a block at a time, both voices summed into one:
// fn(samples, n) per block. Works for one channel (a recording made alone) or two.
async function eachBlock(file, fn) {
  const fh = await fsp.open(file, "r");
  try {
    const head = Buffer.alloc(256);
    await fh.read(head, 0, 256, 0);
    const h = parseWavHeader(head);
    if (h.format !== 3 || h.bitsPerSample !== 32 || h.channels > 2) throw new Error(`${path.basename(file)} isn't an archival recording (32-bit float).`);
    const ch = h.channels;
    const frames = h.dataBytes / (4 * ch);
    const buf = Buffer.alloc(BLOCK_FRAMES * 4 * ch);
    for (let done = 0; done < frames; done += BLOCK_FRAMES) {
      const n = Math.min(BLOCK_FRAMES, frames - done);
      await fh.read(buf, 0, n * 4 * ch, h.dataOffset + done * 4 * ch);
      const s = new Float32Array(buf.buffer, buf.byteOffset, n * ch);
      let mixed = s;
      if (ch === 2) {
        mixed = new Float32Array(n);
        for (let i = 0; i < n; i++) mixed[i] = s[2 * i] + s[2 * i + 1];
      }
      await fn(mixed, n);
    }
    return { sampleRate: h.sampleRate, frames, channels: ch };
  } finally {
    await fh.close();
  }
}

// A stream of the summed voices, for the resampler.
class MixStream {
  constructor(file) {
    this.file = file;
    this.fh = null;
    this.pos = 0;
  }
  async open() {
    this.fh = await fsp.open(this.file, "r");
    const head = Buffer.alloc(256);
    await this.fh.read(head, 0, 256, 0);
    this.h = parseWavHeader(head);
    this.frames = this.h.dataBytes / (4 * this.h.channels);
    return this;
  }
  async read(n) {
    const ch = this.h.channels;
    const out = new Float32Array(n);
    const take = Math.max(0, Math.min(n, this.frames - this.pos));
    if (take) {
      const buf = Buffer.alloc(take * 4 * ch);
      await this.fh.read(buf, 0, buf.length, this.h.dataOffset + this.pos * 4 * ch);
      const s = new Float32Array(buf.buffer, buf.byteOffset, take * ch);
      for (let i = 0; i < take; i++) out[i] = ch === 2 ? s[2 * i] + s[2 * i + 1] : s[i];
      this.pos += take;
    }
    return out;
  }
  close() { return this.fh?.close(); }
}

// Both voices in the centre, at `toRate`, levelled to `peakDb`, 24-bit stereo with TPDF
// dither. Two passes: the first finds the loudest moment (after conversion), the second writes.
export async function pressMix(masterFile, outFile, { peakDb = -1, seed = 1, toRate = READY_RATE } = {}) {
  const probe = await new MixStream(masterFile).open();
  const fromRate = probe.h.sampleRate;
  const rate = toRate || fromRate;
  const outFrames = rate === fromRate ? probe.frames : Math.floor((probe.frames * rate) / fromRate);
  await probe.close();
  const source = async () => {
    const m = await new MixStream(masterFile).open();
    return { m, s: rate === fromRate ? m : new SincResampler(m, fromRate, rate) };
  };
  const BLOCK = 65536;
  let peak = 0;
  {
    const { m, s } = await source();
    for (let done = 0; done < outFrames; done += BLOCK) {
      const v = await s.read(Math.min(BLOCK, outFrames - done));
      for (let i = 0; i < v.length; i++) peak = Math.max(peak, Math.abs(v[i]));
    }
    await m.close();
  }
  const target = 10 ** (peakDb / 20);
  const gain = peak > 0 ? Math.min(target / peak, 10 ** (MAX_GAIN_DB / 20)) : 1;
  const FULL = 8388607; // 2^23 - 1
  let r = seed;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  const hash = crypto.createHash("sha512");
  const tmp = `${outFile}.partial`;
  await fsp.mkdir(path.dirname(outFile), { recursive: true });
  const out = await fsp.open(tmp, "w");
  const { m, s } = await source();
  try {
    const header = pcm24Header({ sampleRate: rate, channels: 2, dataBytes: outFrames * 6 });
    hash.update(header);
    await out.write(header);
    for (let done = 0; done < outFrames; done += BLOCK) {
      const v = await s.read(Math.min(BLOCK, outFrames - done));
      const b = Buffer.alloc(v.length * 6);
      for (let i = 0; i < v.length; i++) {
        const q = Math.max(-FULL - 1, Math.min(FULL, Math.round(v[i] * gain * FULL + (rnd() - rnd()))));
        b.writeIntLE(q, i * 6, 3);
        b.writeIntLE(q, i * 6 + 3, 3);
      }
      hash.update(b);
      await out.write(b);
    }
    await out.sync();
  } finally {
    await out.close();
    await m.close();
  }
  await fsp.rename(tmp, outFile);
  return {
    sha512: hash.digest("hex"),
    bytes: 44 + outFrames * 6,
    sampleRate: rate,
    durationSeconds: +(outFrames / rate).toFixed(3),
    gainDb: +(20 * Math.log10(gain)).toFixed(2),
  };
}

// The Sitting record in a Sitting's folder.
export async function readSittingRecord(sittingDir) {
  const name = (await fsp.readdir(sittingDir)).find((f) => /_sitting-record_\d{4}-\d{2}-\d{2}\.json$/.test(f));
  if (!name) throw new Error("This Sitting's record isn't in its folder.");
  return { name, record: JSON.parse(await fsp.readFile(path.join(sittingDir, name), "utf8")) };
}

// Builds the order's folder from the record-ready files already in the archive (they
// are checked against the record first). order: { id, format, producer, copies }.
// Returns { dir, folderName, files: [{ local, name, sha512, bytes, what }], sheet }.
// outRoot: where the order's folder goes (beside the archive: versions never change).
export async function buildOrderPackage({ sittingDir, sittingFiles, outRoot = sittingDir, order, onProgress }) {
  const format = FORMATS[order.format];
  if (!format) throw new Error(`Not something Sondage's vendors make: ${order.format}`);
  if (!/^\d+$/.test(String(order.id))) throw new Error("Not an order number.");
  const { name: recordName, record } = await readSittingRecord(sittingDir);
  const where = (name) => sittingFiles?.[name] || path.join(sittingDir, name);
  const folderName = `for-producer-order-${order.id}`;
  const dir = path.join(outRoot, folderName);
  await fsp.mkdir(dir, { recursive: true });
  const files = [];
  const sides = record.sides || [];
  if (!sides.length) throw new Error("This recording has no sides.");

  for (const [i, side] of sides.entries()) {
    const ready = side.record_ready;
    if (!ready) throw new Error(`${side.side} has no record-ready file.`);
    const src = where(ready.file);
    if (!fs.existsSync(src)) throw new Error(`${ready.file} isn't on this computer.`);
    // Never send a file that has changed since it was filed.
    onProgress?.({ step: "check", side: side.side, index: i, of: sides.length });
    if ((await sha512File(src)) !== ready.sha512) throw new Error(`${ready.file} has changed since it was filed. Nothing was sent. Please call Sondage.`);
    const local = path.join(dir, ready.file);
    await fsp.copyFile(src, local);
    const bytes = (await fsp.stat(local)).size;
    files.push({ local, name: ready.file, sha512: ready.sha512, bytes, what: `${side.side}: both voices centred, 24-bit stereo, ${ready.sample_rate} Hz, ${fmtTime(side.duration_seconds)}; raised ${ready.gain_db} dB so the loudest moment is -1 dBFS; nothing else changed`, side: side.side, durationSeconds: side.duration_seconds });
  }

  const m = sides[0].record_ready.file.match(/^(.*)_record-ready-side-[a-z]_(\d{4}-\d{2}-\d{2})\.wav$/);
  if (!m) throw new Error(`Unexpected file name: ${sides[0].record_ready.file}`);
  const [, base, date] = m;
  const orderName = `${base}_order-${order.id}_${date}.json`;
  const how = {
    vinyl: "Each file is one side of the record, in order.",
    cassette: "Each file is one side of the tape, in order.",
    thumb_drive: "Copy these files, the order sheet and nothing else onto the drive.",
    bound_transcript: "Transcribe Side A, then Side B. Please mark anything you can't make out rather than guessing.",
  }[order.format];
  const sheet = {
    order: Number(order.id),
    format: format.name,
    copies: order.copies || 1,
    producer: order.producer || null,
    season_key: record.season_key,
    recording: record.recording,
    type: record.type,
    recorded: { started_at: record.started_at, ended_at: record.ended_at },
    how_to_use: `${how} The sound is otherwise exactly as recorded: please don't add music, effects or edits.`,
    files: files.map(({ name, sha512, bytes, what }) => ({ file: name, sha512, bytes, what })),
    checked_against: recordName,
    made_at: new Date().toISOString(),
  };
  const orderLocal = path.join(dir, orderName);
  await fsp.writeFile(orderLocal, JSON.stringify(sheet, null, 2) + "\n");
  files.push({ local: orderLocal, name: orderName, sha512: await sha512File(orderLocal), bytes: (await fsp.stat(orderLocal)).size, what: "The order: what each file is, with SHA-512s" });
  return { dir, folderName, files, sheet };
}

const fmtTime = (secs) => {
  const s = Math.round(secs);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
