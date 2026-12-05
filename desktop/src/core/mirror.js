// An exact copy of the Speaker's archive somewhere else: another synced folder, an
// external drive. Copies what the other place doesn't have yet, checks each copied file
// against its SHA-512, and writes the inventories last, so a copy that stops part-way
// never claims to hold a file it doesn't. Never deletes or overwrites a kept file.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { sha512File, verifyObject, ensureStorageRoot } from "./ocfl.js";

async function walk(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

const isInventory = (f) => /^inventory\.json(\.sha512)?$/.test(path.basename(f));

// from, to: storage roots (…/sondage-archive). id: the object (the Season key).
export async function mirrorObject({ from, to, id }) {
  // to: …/sondage-archive/aip inside a destination folder, which must be there.
  const place = path.dirname(path.dirname(to));
  if (!fs.existsSync(place)) throw new Error(`${place} isn't reachable (is the drive plugged in?).`);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await ensureStorageRoot(to);
  const src = path.join(from, id);
  const dest = path.join(to, id);
  const all = await walk(src);
  const content = all.filter((f) => !isInventory(f));
  const inventories = all.filter(isInventory)
    // version inventories before the root one
    .sort((a, b) => (path.dirname(a) === src) - (path.dirname(b) === src));
  let copied = 0;
  for (const f of content) {
    const target = path.join(dest, path.relative(src, f));
    if (fs.existsSync(target)) continue; // content is never changed once written
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(f, `${target}.partial`);
    if ((await sha512File(`${target}.partial`)) !== (await sha512File(f))) {
      await fsp.rm(`${target}.partial`, { force: true });
      throw new Error(`${path.basename(f)} didn't copy correctly.`);
    }
    await fsp.rename(`${target}.partial`, target);
    copied++;
  }
  for (const f of inventories) {
    const target = path.join(dest, path.relative(src, f));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(f, `${target}.partial`);
    await fsp.rename(`${target}.partial`, target);
  }
  const check = await verifyObject(dest);
  if (!check.ok) throw new Error(`The copy didn't check out: ${check.problems[0]}`);
  return { copied, files: check.files };
}
