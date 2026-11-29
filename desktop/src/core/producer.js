// A copy of a Sitting made ready for a producer to press a record, duplicate a
// cassette or put on a VHS tape.
//
// The masters keep each person on their own channel (the Senior Fellow left, the
// Scholar right), which is right for the archive but wrong for a record: each voice
// would come out of one speaker. So for each side this makes a "press" file with
// both voices in the centre, raised so the loudest moment sits at -1 dBFS, and
// otherwise untouched: 24-bit stereo WAV at the master's own rate (what cutting and
// duplicating houses ask for). The masters themselves are never sent or changed.
//
// Everything goes in one folder beside the Sitting, named for the order:
//   sitting-03/for-producer-order-1042/
//     2027-ruiz-eleanor_sitting-03_press-side-a_2027-02-02.wav
//     2027-ruiz-eleanor_sitting-03_press-side-b_2027-02-02.wav
//     (VHS: each camera's video for each side too)
//     2027-ruiz-eleanor_sitting-03_order-1042_2027-02-02.json   what's in it, with SHA-512s

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { parseWavHeader } from "./wav.js";
import { sha512File } from "./sitting.js";

export const FORMATS = {
  vinyl: { name: "Vinyl record", video: false },
  cassette: { name: "Cassette", video: false },
  vhs: { name: "VHS tape", video: true },
};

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

// Reads a two-channel float master a block at a time: fn(left, right) per block.
async function eachBlock(file, fn) {
  const fh = await fsp.open(file, "r");
  try {
    const head = Buffer.alloc(256);
    await fh.read(head, 0, 256, 0);
    const h = parseWavHeader(head);
    if (h.format !== 3 || h.bitsPerSample !== 32 || h.channels !== 2) throw new Error(`${path.basename(file)} isn't a two-channel 32-bit float master.`);
    const frames = h.dataBytes / 8;
    const buf = Buffer.alloc(BLOCK_FRAMES * 8);
    for (let done = 0; done < frames; done += BLOCK_FRAMES) {
      const n = Math.min(BLOCK_FRAMES, frames - done);
      await fh.read(buf, 0, n * 8, h.dataOffset + done * 8);
      const s = new Float32Array(buf.buffer, buf.byteOffset, n * 2);
      await fn(s, n);
    }
    return { sampleRate: h.sampleRate, frames };
  } finally {
    await fh.close();
  }
}

// Both voices in the centre, levelled to `peakDb`, as 24-bit stereo with TPDF dither.
export async function pressMix(masterFile, outFile, { peakDb = -1, seed = 1 } = {}) {
  let peak = 0;
  const { sampleRate, frames } = await eachBlock(masterFile, (s, n) => {
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(s[2 * i] + s[2 * i + 1]));
  });
  const target = 10 ** (peakDb / 20);
  const gain = peak > 0 ? Math.min(target / peak, 10 ** (MAX_GAIN_DB / 20)) : 1;
  const FULL = 8388607; // 2^23 - 1
  let r = seed;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  const hash = crypto.createHash("sha512");
  const tmp = `${outFile}.partial`;
  const out = await fsp.open(tmp, "w");
  try {
    const header = pcm24Header({ sampleRate, channels: 2, dataBytes: frames * 6 });
    hash.update(header);
    await out.write(header);
    await eachBlock(masterFile, async (s, n) => {
      const b = Buffer.alloc(n * 6);
      for (let i = 0; i < n; i++) {
        const v = (s[2 * i] + s[2 * i + 1]) * gain;
        const q = Math.max(-FULL - 1, Math.min(FULL, Math.round(v * FULL + (rnd() - rnd()))));
        b.writeIntLE(q, i * 6, 3);
        b.writeIntLE(q, i * 6 + 3, 3);
      }
      hash.update(b);
      await out.write(b);
    });
    await out.sync();
  } finally {
    await out.close();
  }
  await fsp.rename(tmp, outFile);
  return {
    sha512: hash.digest("hex"),
    bytes: 44 + frames * 6,
    sampleRate,
    durationSeconds: +(frames / sampleRate).toFixed(3),
    gainDb: +(20 * Math.log10(gain)).toFixed(2),
  };
}

// The Sitting record in a Sitting's folder.
export async function readSittingRecord(sittingDir) {
  const name = (await fsp.readdir(sittingDir)).find((f) => /_sitting-record_\d{4}-\d{2}-\d{2}\.json$/.test(f));
  if (!name) throw new Error("This Sitting's record isn't in its folder.");
  return { name, record: JSON.parse(await fsp.readFile(path.join(sittingDir, name), "utf8")) };
}

// Builds the order's folder. order: { id, format, producer, copies }.
// Returns { dir, folderName, files: [{ local, name, sha512, bytes, what }] }.
// outRoot: where the order's folder goes (beside the archive: versions never change).
export async function buildOrderPackage({ sittingDir, outRoot = sittingDir, order, onProgress }) {
  const format = FORMATS[order.format];
  if (!format) throw new Error(`Not a format Sondage makes: ${order.format}`);
  if (!/^\d+$/.test(String(order.id))) throw new Error("Not an order number.");
  const { name: recordName, record } = await readSittingRecord(sittingDir);
  const folderName = `for-producer-order-${order.id}`;
  const dir = path.join(outRoot, folderName);
  await fsp.mkdir(dir, { recursive: true });
  const files = [];
  const sides = record.sides || [];
  if (!sides.length) throw new Error("This Sitting has no sides recorded.");

  for (const [i, side] of sides.entries()) {
    const master = path.join(sittingDir, side.master_file);
    if (!fs.existsSync(master)) throw new Error(`${side.master_file} isn't on this computer.`);
    // Never send a master that has changed since it was recorded.
    onProgress?.({ step: "check", side: side.side });
    if ((await sha512File(master)) !== side.sha512) throw new Error(`${side.master_file} has changed since it was recorded. Nothing was sent. Please call Sondage.`);
    const name = side.master_file.replace("_master-side-", "_press-side-");
    if (name === side.master_file) throw new Error(`Unexpected master name: ${side.master_file}`);
    onProgress?.({ step: "mix", side: side.side, index: i, of: sides.length });
    const local = path.join(dir, name);
    const mix = await pressMix(master, local);
    files.push({ local, name, sha512: mix.sha512, bytes: mix.bytes, what: `${side.side}: both voices centred, 24-bit stereo, ${mix.sampleRate} Hz, ${fmtTime(mix.durationSeconds)}; raised ${mix.gainDb} dB so the loudest moment is -1 dBFS; nothing else changed`, side: side.side, durationSeconds: mix.durationSeconds });
    if (format.video) {
      for (const v of side.video || []) {
        const local = path.join(sittingDir, v.file);
        if (!fs.existsSync(local)) continue;
        files.push({ local, name: v.file, sha512: v.sha512, bytes: v.bytes, what: `${side.side}: ${v.who}'s camera (${v.how})`, side: side.side });
      }
    }
  }

  const base = record.sides[0].master_file.split("_master-side-")[0];
  const date = (record.sides[0].master_file.match(/_(\d{4}-\d{2}-\d{2})\.wav$/) || [])[1];
  const orderName = `${base}_order-${order.id}_${date}.json`;
  const sheet = {
    order: Number(order.id),
    format: format.name,
    copies: order.copies || 1,
    producer: order.producer || null,
    season_key: record.season_key,
    sitting: record.sitting,
    recorded: { started_at: record.started_at, ended_at: record.ended_at },
    how_to_use: format.video
      ? "Side A, then Side B, one after the other. Use the press files for the sound; the videos are each person's camera for each side."
      : `Each press file is one side${order.format === "vinyl" ? " of the record" : " of the tape"}, in order. The sound is otherwise exactly as recorded: please don't add music, effects or edits.`,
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
