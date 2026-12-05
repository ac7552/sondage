// Folders that a cloud app (Google Drive, Dropbox, OneDrive, iCloud Drive) keeps
// in step with the cloud. A Sitting filed inside one is copied to the Senior
// Fellow's own cloud account by that company's app, with nothing more from us:
// no sign-in here, no keys, nothing for Sondage to hold.
//
// Found by looking where each app puts its folder. Nothing is created here.

import fs from "node:fs";
import nodePath from "node:path";

const LABELS = {
  "google-drive": "Google Drive",
  dropbox: "Dropbox",
  onedrive: "OneDrive",
  icloud: "iCloud Drive",
};

const realFs = {
  isDir: (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  list: (p) => {
    try {
      return fs.readdirSync(p);
    } catch {
      return [];
    }
  },
};

// Returns [{ kind, label, path }], most likely first, each folder once.
export function detectSyncFolders({ home, platform = process.platform, io = realFs } = {}) {
  // Paths follow the platform asked about (so a Mac's layout can be checked anywhere).
  const path = platform === "win32" ? nodePath.win32 : nodePath.posix;
  const found = [];
  const within = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
  // Each folder once; and not both "Google Drive" and the "My Drive" inside it.
  const add = (kind, p) => {
    if (p && io.isDir(p) && !found.some((f) => within(f.path, p))) found.push({ kind, label: LABELS[kind], path: p });
  };
  const cloudStorage = path.join(home, "Library", "CloudStorage");

  if (platform === "darwin") {
    // Google Drive for desktop: ~/Library/CloudStorage/GoogleDrive-<email>/My Drive
    // (the "My Drive" folder's name follows the Mac's language, so take the first
    // folder that isn't a shared drive, another computer, or hidden).
    for (const acct of io.list(cloudStorage).filter((n) => n.startsWith("GoogleDrive-"))) {
      const base = path.join(cloudStorage, acct);
      const mine = io.list(base).find((n) => n === "My Drive") || io.list(base).find((n) => !n.startsWith(".") && !/^(Shared drives|Other computers)$/i.test(n));
      add("google-drive", mine && path.join(base, mine));
    }
    for (const n of io.list(cloudStorage).filter((x) => x.startsWith("Dropbox"))) add("dropbox", path.join(cloudStorage, n));
    for (const n of io.list(cloudStorage).filter((x) => x.startsWith("OneDrive"))) add("onedrive", path.join(cloudStorage, n));
    add("icloud", path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs"));
  }
  if (platform === "win32") {
    // Google Drive for desktop shows up as its own drive letter, usually G:.
    for (const letter of "GHIJKLMNOPQRSTUVWXYZDEF") add("google-drive", `${letter}:\\My Drive`);
    add("onedrive", path.join(home, "OneDrive"));
  }
  // Older apps, and Linux.
  add("google-drive", path.join(home, "Google Drive", "My Drive"));
  add("google-drive", path.join(home, "Google Drive"));
  add("dropbox", path.join(home, "Dropbox"));
  return found;
}

// Which cloud app, if any, keeps `dir` in step with the cloud.
export function syncedBy(dir, folders, path = nodePath) {
  const d = path.resolve(dir);
  return folders.find((f) => d === path.resolve(f.path) || d.startsWith(path.resolve(f.path) + path.sep)) || null;
}

export const labelFor = (kind) => LABELS[kind] || "the cloud";

// What kind of storage a folder is on: "cloud" (a folder a cloud app keeps in step),
// "drive" (an external or removable drive) or "computer" (this computer's own disk).
// Stephen: destinations must cover at least two kinds.
export function storageKind(dir, folders = [], platform = process.platform) {
  if (!dir) return "computer";
  if (syncedBy(dir, folders)) return "cloud";
  const p = String(dir);
  if (platform === "darwin" && /^\/Volumes\/[^/]+/.test(p)) return "drive";
  if (platform === "linux" && /^\/(media|mnt|run\/media)\/[^/]+/.test(p)) return "drive";
  if (platform === "win32") {
    const sys = (process.env.SystemDrive || "C:").toUpperCase();
    const drive = (p.match(/^([a-z]:)/i) || [])[1];
    if ((drive && drive.toUpperCase() !== sys) || /^\\\\/.test(p)) return "drive";
  }
  return "computer";
}
