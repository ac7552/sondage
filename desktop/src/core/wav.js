// 32-bit float WAV (IEEE float, format tag 3) — the format the Sondage Standard asks for.

export const WAV_HEADER_BYTES = 58;

export function wavHeader({ sampleRate, channels = 1, dataBytes }) {
  const b = Buffer.alloc(WAV_HEADER_BYTES);
  const frames = dataBytes / (4 * channels);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(WAV_HEADER_BYTES - 8 + dataBytes, 4);
  b.write("WAVE", 8, "ascii");
  b.write("fmt ", 12, "ascii");
  b.writeUInt32LE(18, 16); // fmt chunk size (with cbSize)
  b.writeUInt16LE(3, 20); // WAVE_FORMAT_IEEE_FLOAT
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * channels * 4, 28); // byte rate
  b.writeUInt16LE(channels * 4, 32); // block align
  b.writeUInt16LE(32, 34); // bits per sample
  b.writeUInt16LE(0, 36); // cbSize
  b.write("fact", 38, "ascii");
  b.writeUInt32LE(4, 42);
  b.writeUInt32LE(frames, 46);
  b.write("data", 50, "ascii");
  b.writeUInt32LE(dataBytes, 54);
  return b;
}

// Reads just enough of a WAV header to find the samples. Works for any chunk order.
export function parseWavHeader(buf) {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Not a WAV file");
  }
  let off = 12;
  const info = {};
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      info.format = buf.readUInt16LE(off + 8);
      info.channels = buf.readUInt16LE(off + 10);
      info.sampleRate = buf.readUInt32LE(off + 12);
      info.bitsPerSample = buf.readUInt16LE(off + 22);
    } else if (id === "data") {
      info.dataOffset = off + 8;
      info.dataBytes = size;
      return info;
    }
    off += 8 + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

// ---------------------------------------------------------------- Broadcast WAVE (Studio)
//
// Sondage Studio keeps every recording as Broadcast WAVE (EBU Tech 3285, version 1):
// a WAV file with a "bext" chunk that says what it is, who made it and when, followed
// by 24-bit integer PCM. PRONOM fmt/2.

// bext text fields are ASCII: accents are dropped (María → Maria), other marks become "-".
const ascii = (text) => String(text || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "-");
const fixed = (b, off, len, text) => b.write(ascii(text).slice(0, len), off, len, "ascii");

// bext: { description, originator, reference, date: "YYYY-MM-DD", time: "HH:MM:SS", history }
export function bwfHeader({ sampleRate, channels, frames, bext }) {
  const history = Buffer.from(ascii(bext.history) + "\r\n", "ascii");
  const bextSize = 602 + history.length + ((602 + history.length) % 2);
  const b = Buffer.alloc(8 + bextSize);
  b.write("bext", 0, "ascii");
  b.writeUInt32LE(bextSize, 4);
  const o = 8;
  fixed(b, o, 256, bext.description);
  fixed(b, o + 256, 32, bext.originator || "Sondage Studio");
  fixed(b, o + 288, 32, bext.reference);
  fixed(b, o + 320, 10, bext.date);
  fixed(b, o + 330, 8, bext.time);
  b.writeUInt32LE(0, o + 338); // time reference (samples since midnight): not used
  b.writeUInt32LE(0, o + 342);
  b.writeUInt16LE(1, o + 346); // version 1
  // UMID (64), loudness (10) and reserved (180) stay zero.
  history.copy(b, o + 602);
  const dataBytes = frames * channels * 3;
  const fmt = Buffer.alloc(8 + 16);
  fmt.write("fmt ", 0, "ascii");
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8); // PCM
  fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(sampleRate, 12);
  fmt.writeUInt32LE(sampleRate * channels * 3, 16);
  fmt.writeUInt16LE(channels * 3, 20);
  fmt.writeUInt16LE(24, 22);
  const data = Buffer.alloc(8);
  data.write("data", 0, "ascii");
  data.writeUInt32LE(dataBytes, 4);
  const riff = Buffer.alloc(12);
  riff.write("RIFF", 0, "ascii");
  riff.writeUInt32LE(4 + b.length + fmt.length + data.length + dataBytes, 4);
  riff.write("WAVE", 8, "ascii");
  return Buffer.concat([riff, b, fmt, data]);
}

// Float samples (-1..1) to 24-bit little-endian integers, rounded, never wrapping.
// Returns the number of samples that had to be held at full scale.
export function toPcm24(floats, out, offset = 0) {
  let clipped = 0;
  for (let i = 0; i < floats.length; i++) {
    let q = Math.round(floats[i] * 8388607);
    if (q > 8388607) { q = 8388607; clipped++; } else if (q < -8388608) { q = -8388608; clipped++; }
    out.writeIntLE(q, offset + i * 3, 3);
  }
  return clipped;
}

// Reads a WAV file's samples (PCM 16/24/32-bit or 32-bit float) a block at a time as
// floats: fn(interleaved Float32Array, frames, header) per block.
export async function eachWavBlock(file, fn, blockFrames = 48000) {
  const { default: fsp } = await import("node:fs/promises");
  const fh = await fsp.open(file, "r");
  try {
    const head = Buffer.alloc(4096);
    await fh.read(head, 0, 4096, 0);
    const h = parseWavHeader(head);
    const bytes = h.bitsPerSample / 8;
    const frameBytes = bytes * h.channels;
    const frames = Math.floor(h.dataBytes / frameBytes);
    const buf = Buffer.alloc(blockFrames * frameBytes);
    for (let done = 0; done < frames; done += blockFrames) {
      const n = Math.min(blockFrames, frames - done);
      await fh.read(buf, 0, n * frameBytes, h.dataOffset + done * frameBytes);
      const out = new Float32Array(n * h.channels);
      for (let i = 0; i < n * h.channels; i++) {
        const at = i * bytes;
        if (h.format === 3) out[i] = buf.readFloatLE(at);
        else if (bytes === 3) out[i] = buf.readIntLE(at, 3) / 8388608;
        else if (bytes === 2) out[i] = buf.readInt16LE(at) / 32768;
        else out[i] = buf.readInt32LE(at) / 2147483648;
      }
      await fn(out, n, h);
    }
    return { ...h, frames };
  } finally {
    await fh.close();
  }
}
