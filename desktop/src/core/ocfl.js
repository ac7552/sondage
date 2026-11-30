// The Senior Fellow's archive as OCFL (Oxford Common File Layout 1.1): the storage
// layout an OAIS archive keeps its packages in.
//
//   vault/sondage-archive/                    the storage root  (0=ocfl_1.1)
//     2027-ruiz-eleanor/                      one object per Season (0=ocfl_object_1.1)
//       inventory.json, inventory.json.sha512 every file, its SHA-512, every version
//       v1/content/00-about-this-archive/...  how to read the formats (first version only)
//       v1/content/03-sittings/sitting-01/... the first Sitting filed
//       v2/content/03-sittings/sitting-02/... the next: a new version, nothing earlier changes
//
// A version is never changed once written. Each version's state lists every file the
// archive holds at that point (earlier Sittings too), so v2 is the whole archive as it
// stood after Sitting 02. A file identical to one already kept isn't copied again.
// https://ocfl.io/1.1/spec/

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

export const OBJECT_DECLARATION = "0=ocfl_object_1.1";
export const ROOT_DECLARATION = "0=ocfl_1.1";
export const INVENTORY_TYPE = "https://ocfl.io/1.1/spec/#inventory";
const CONTENT = "content";

export async function sha512File(file) {
  const h = crypto.createHash("sha512");
  for await (const part of fs.createReadStream(file)) h.update(part);
  return h.digest("hex");
}
const sha512Text = (text) => crypto.createHash("sha512").update(text).digest("hex");

async function writeDurable(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.partial`;
  const fh = await fsp.open(tmp, "w");
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, file);
}

// The storage root: the declaration, and how objects are laid out in it (each object's
// directory is named with its identifier, the Season key).
export async function ensureStorageRoot(root) {
  await fsp.mkdir(root, { recursive: true });
  const decl = path.join(root, ROOT_DECLARATION);
  if (!fs.existsSync(decl)) await writeDurable(decl, "ocfl_1.1\n");
  const layout = path.join(root, "ocfl_layout.json");
  if (!fs.existsSync(layout)) {
    await writeDurable(layout, JSON.stringify({ extension: "0002-flat-direct-storage-layout", description: "Each object's directory is named with its identifier: the Season key, e.g. 2027-ruiz-eleanor." }, null, 2) + "\n");
  }
}

export async function readInventory(objectDir) {
  try {
    return JSON.parse(await fsp.readFile(path.join(objectDir, "inventory.json"), "utf8"));
  } catch {
    return null;
  }
}

const versionName = (n) => `v${n}`;
const versionNumber = (v) => Number(String(v).slice(1));

// Where a digest's file is, relative to the object root (the first copy).
const contentPathFor = (inv, digest) => inv.manifest[digest]?.[0];

// Lists every file under dir, relative to it, with / separators.
async function walk(dir, base = dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p, base)));
    else if (e.isFile() && !e.name.endsWith(".partial")) out.push(path.relative(base, p).split(path.sep).join("/"));
  }
  return out;
}

// An archive made before this (Sittings in v1/content with no inventory) becomes an
// OCFL object as it stands: every file already there is recorded as version 1.
async function adopt(objectDir, id) {
  const v1 = path.join(objectDir, "v1", CONTENT);
  const files = (await walk(v1)).filter((f) => !f.startsWith("."));
  const inv = { id, type: INVENTORY_TYPE, digestAlgorithm: "sha512", head: "v1", contentDirectory: CONTENT, manifest: {}, versions: {} };
  const state = {};
  for (const logical of files) {
    const digest = await sha512File(path.join(v1, logical));
    (inv.manifest[digest] ||= []).push(`v1/${CONTENT}/${logical}`);
    (state[digest] ||= []).push(logical);
  }
  inv.versions.v1 = { created: new Date().toISOString(), state, message: "The archive as it was before it was kept as OCFL: recorded as it stands, nothing moved.", user: { name: "Sondage desktop app" } };
  await writeInventory(objectDir, inv, "v1");
  return inv;
}

async function writeInventory(objectDir, inv, version) {
  const text = JSON.stringify(inv, null, 2) + "\n";
  const digest = sha512Text(text);
  // The version's own copy first, then the root's; each sidecar last.
  for (const dir of [path.join(objectDir, version), objectDir]) {
    await writeDurable(path.join(dir, "inventory.json"), text);
    await writeDurable(path.join(dir, "inventory.json.sha512"), `${digest} inventory.json\n`);
  }
}

// The object for `id` under the storage root, made if new (or adopted if it predates OCFL).
export async function openObject(root, id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`Not an archive identifier: ${id}`);
  await ensureStorageRoot(root);
  const dir = path.join(root, id);
  let inv = await readInventory(dir);
  if (!inv && fs.existsSync(path.join(dir, "v1"))) inv = await adopt(dir, id);
  if (!fs.existsSync(path.join(dir, OBJECT_DECLARATION))) await writeDurable(path.join(dir, OBJECT_DECLARATION), "ocfl_object_1.1\n");
  return { dir, inv };
}

// Every logical path in the head version, with its digest.
export function headState(inv) {
  const out = new Map();
  if (!inv) return out;
  for (const [digest, paths] of Object.entries(inv.versions[inv.head].state)) for (const p of paths) out.set(p, digest);
  return out;
}

// Adds a version holding `files` ([{ src, logical, sha512 }]) on top of what the head
// version holds. Logical paths already held with the same contents are left alone; one
// held with different contents is refused: nothing kept is ever replaced.
// Returns { version, files: [{ logical, path }] } (path: where each file is on disk),
// or { version: null } if every file was already there.
// replace: a logical file whose contents may change in this version (the LSP's latest
// word on a recording). Earlier versions keep what it said before.
export async function addVersion(root, id, files, { message, user, created = new Date().toISOString(), replace = false } = {}) {
  const { dir, inv: before } = await openObject(root, id);
  const held = headState(before);
  const fresh = [];
  for (const f of files) {
    const was = held.get(f.logical);
    if (was === f.sha512) continue;
    if (was && !replace) throw new Error(`${path.posix.basename(f.logical)} is already in the archive with different contents. Nothing was overwritten. Please call Sondage.`);
    fresh.push(f);
  }
  const where = (inv, f) => path.join(dir, ...contentPathFor(inv, f.sha512).split("/"));
  if (!fresh.length) return { version: null, files: files.map((f) => ({ logical: f.logical, path: where(before, f) })) };

  const n = before ? versionNumber(before.head) + 1 : 1;
  const v = versionName(n);
  const inv = before ? structuredClone(before) : { id, type: INVENTORY_TYPE, digestAlgorithm: "sha512", head: v, contentDirectory: CONTENT, manifest: {}, versions: {} };
  // A version folder the inventory doesn't list was never finished (the computer
  // stopped part-way): it holds nothing kept, so start it again.
  if (fs.existsSync(path.join(dir, v))) await fsp.rm(path.join(dir, v), { recursive: true, force: true });
  const state = before ? structuredClone(before.versions[before.head].state) : {};
  for (const f of fresh) {
    const was = held.get(f.logical);
    if (was) {
      state[was] = state[was].filter((l) => l !== f.logical);
      if (!state[was].length) delete state[was];
    }
    if (!inv.manifest[f.sha512]) {
      const contentPath = `${v}/${CONTENT}/${f.logical}`;
      const dest = path.join(dir, ...contentPath.split("/"));
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.copyFile(f.src, `${dest}.partial`);
      if ((await sha512File(`${dest}.partial`)) !== f.sha512) {
        await fsp.rm(`${dest}.partial`, { force: true });
        throw new Error(`${path.posix.basename(f.logical)} didn't copy correctly. Nothing was filed.`);
      }
      await fsp.rename(`${dest}.partial`, dest);
      inv.manifest[f.sha512] = [contentPath];
    }
    (state[f.sha512] ||= []).push(f.logical);
  }
  inv.head = v;
  inv.versions[v] = { created, state, ...(message ? { message } : {}), ...(user ? { user } : {}) };
  await writeInventory(dir, inv, v);
  return { version: v, files: files.map((f) => ({ logical: f.logical, path: where(inv, f) })) };
}

// The folder on disk holding the files under a logical folder (e.g. 03-sittings/sitting-03),
// and where each one is. (Every file of a Sitting is filed in the same version.)
export async function locate(root, id, logicalDir) {
  const dir = path.join(root, id);
  const inv = await readInventory(dir);
  if (!inv) return null;
  const prefix = logicalDir.replace(/\/$/, "") + "/";
  const files = [];
  for (const [logical, digest] of headState(inv)) {
    if (logical.startsWith(prefix)) files.push({ logical, name: logical.slice(prefix.length), path: path.join(dir, ...contentPathFor(inv, digest).split("/")), sha512: digest });
  }
  if (!files.length) return null;
  // The recording's own folder (some files sit in a subfolder such as raw/).
  const top = files.find((f) => !f.name.includes("/")) || files[0];
  return { dir: path.dirname(top.path), files };
}

// Checks an object: the inventory against its sidecar, every file against its SHA-512,
// and that nothing is missing. Returns { ok, files, problems }.
export async function verifyObject(objectDir) {
  const problems = [];
  let text;
  try {
    text = await fsp.readFile(path.join(objectDir, "inventory.json"), "utf8");
  } catch {
    return { ok: false, files: 0, problems: ["The archive's list of files (inventory.json) is missing."] };
  }
  const side = await fsp.readFile(path.join(objectDir, "inventory.json.sha512"), "utf8").catch(() => "");
  if (side.split(/\s+/)[0] !== sha512Text(text)) problems.push("The archive's list of files doesn't match its own fingerprint.");
  const inv = JSON.parse(text);
  if (!fs.existsSync(path.join(objectDir, OBJECT_DECLARATION))) problems.push("The archive's declaration file is missing.");
  let files = 0;
  for (const [digest, paths] of Object.entries(inv.manifest)) {
    for (const p of paths) {
      files++;
      const f = path.join(objectDir, ...p.split("/"));
      if (!fs.existsSync(f)) problems.push(`${p} is missing.`);
      else if ((await sha512File(f)) !== digest) problems.push(`${p} has changed.`);
    }
  }
  return { ok: problems.length === 0, files, versions: Object.keys(inv.versions).length, problems };
}

// Every object under a storage root.
export async function listObjects(root) {
  const out = [];
  for (const e of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() && fs.existsSync(path.join(root, e.name, OBJECT_DECLARATION))) out.push(path.join(root, e.name));
  }
  return out;
}
