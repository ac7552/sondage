// Sondage desktop — main process.
// Holds the Fellow's keys, writes every recorded chunk to disk, and seals capsules.
// The window never sees a private key: it asks this process to sign and seal.

import { app, BrowserWindow, ipcMain, session, dialog, shell, systemPreferences, protocol } from "electron";
import fs from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import fsp from "node:fs/promises";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as store from "./store.js";
import * as keys from "../core/keys.js";
import { RecordingSession } from "../core/capsule.js";
import { Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import os from "node:os";
import { openAndVerify, readReceipt, checkAgainstReceipt, expectedFromReceipt } from "../core/verify.js";
import { certificateHtml } from "../core/certificate.js";
import { sittingNames, objectId, personSlug, normalType, groupSides, writeSide, bextFor, sittingRecord, makeBag, ingestBag, sha512File, RATE } from "../core/sitting.js";
import { audioReport } from "../core/report.js";
import { mirrorObject } from "../core/mirror.js";
import { detectSyncFolders, syncedBy as syncedFolder, storageKind } from "../core/syncfolders.js";
import { premisXml, sondageManifest } from "../core/premis.js";
import { verifyObject, listObjects } from "../core/ocfl.js";

const here = path.dirname(fileURLToPath(import.meta.url));

// Development switches (never set in a release build):
//   SONDAGE_USER_DATA   keep this run's settings and keys in a separate folder
//   SONDAGE_FAKE_MEDIA  use a synthetic microphone and camera, for automated tests
if (process.env.SONDAGE_USER_DATA) app.setPath("userData", process.env.SONDAGE_USER_DATA);
if (process.env.SONDAGE_FAKE_MEDIA) {
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
  // A stand-in camera image (e2e/make-camera.mjs) instead of the green test pattern.
  if (process.env.SONDAGE_FAKE_VIDEO) app.commandLine.appendSwitch("use-file-for-fake-video-capture", process.env.SONDAGE_FAKE_VIDEO);
  // Test machines have no graphics card: draw 3D in software so the cassette shows as it will.
  app.commandLine.appendSwitch("use-angle", "swiftshader");
  app.commandLine.appendSwitch("enable-unsafe-swiftshader");
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
}
const sessions = new Map(); // interview id -> RecordingSession

// Opened recordings play from a private temporary folder through this app-only
// address; the folder is deleted when the app closes.
protocol.registerSchemesAsPrivileged([{ scheme: "sondage-media", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]);
const listenRoot = path.join(app.getPath("temp"), `sondage-listen-${process.pid}`);
app.on("will-quit", () => fs.rmSync(listenRoot, { recursive: true, force: true }));

function createWindow() {
  const win = new BrowserWindow({
    width: 1240,
    height: 860,
    minWidth: 960,
    minHeight: 680,
    title: "Sondage Studio",
    backgroundColor: "#f6f3ec",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(here, "..", "renderer", "index.html"));
  // Links open in the person's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
}

app.whenReady().then(async () => {
  // Only microphone and camera are ever allowed.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === "media"));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "media");
  if (process.platform === "darwin") {
    await systemPreferences.askForMediaAccess("microphone").catch(() => {});
    await systemPreferences.askForMediaAccess("camera").catch(() => {});
  }
  protocol.handle("sondage-media", (req) => {
    const u = new URL(req.url);
    const file = path.resolve(listenRoot, u.hostname, "." + decodeURIComponent(u.pathname));
    if (!file.startsWith(listenRoot + path.sep) || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
    // Serve byte ranges so the player can jump to any point in a long recording.
    const size = fs.statSync(file).size;
    const type = file.endsWith(".wav") ? "audio/wav" : file.endsWith(".webm") ? "video/webm" : "application/octet-stream";
    const m = (req.headers.get("range") || "").match(/bytes=(\d*)-(\d*)/);
    if (!m) return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { "Content-Type": type, "Content-Length": String(size), "Accept-Ranges": "bytes" } });
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { "Content-Type": type, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes" },
    });
  });
  createWindow();
  app.on("activate", () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on("window-all-closed", () => process.platform !== "darwin" && app.quit());

const handle = (channel, fn) =>
  ipcMain.handle(channel, async (_e, arg) => {
    try {
      return { ok: true, value: await fn(arg || {}) };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });

// ---------------------------------------------------------------- settings

handle("config:get", () => {
  const c = store.config();
  const auth = store.readSecret("auth");
  return { ...c, signedIn: !!auth, user: auth?.user || null, platform: process.platform, keychain: store.keychainAvailable(), version: app.getVersion() };
});
handle("config:set", ({ serverUrl, vaultDir, tsaUrl, storageSkipped }) => store.writeConfig({ ...(serverUrl ? { serverUrl: serverUrl.replace(/\/+$/, "") } : {}), ...(vaultDir ? { vaultDir } : {}), ...(tsaUrl !== undefined ? { tsaUrl } : {}), ...(storageSkipped !== undefined ? { storageSkipped: !!storageSkipped } : {}) }));
handle("vault:choose", async () => {
  const r = await dialog.showOpenDialog({ title: "Choose where your sealed capsules are kept", properties: ["openDirectory", "createDirectory"] });
  if (r.canceled || !r.filePaths[0]) return null;
  store.writeConfig({ vaultDir: r.filePaths[0] });
  return r.filePaths[0];
});

// ---------------------------------------------------------------- web app API

async function api(method, pathname, body) {
  const { serverUrl } = store.config();
  const auth = store.readSecret("auth");
  const res = await fetch(serverUrl + pathname, {
    method,
    headers: { "Content-Type": "application/json", Accept: "application/json", ...(auth ? { Authorization: `Bearer ${auth.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    // An HTML page instead of JSON: usually a server error, or another program on that address.
    const title = (text.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
    const h1 = (text.match(/<h1>([^<]*)<\/h1>/i) || [])[1] || "";
    throw new Error(`The server at ${serverUrl} answered with a web page instead of data (status ${res.status}${h1 || title ? `: ${(h1 || title).trim()}` : ""}). Check the Terminal window running the Sondage web app for the error.`);
  }
  if (!res.ok) throw new Error(data.error || `The Sondage server answered ${res.status}`);
  return data;
}

handle("auth:signIn", async ({ serverUrl, email, password }) => {
  if (serverUrl) store.writeConfig({ serverUrl: serverUrl.replace(/\/+$/, "") });
  const data = await api("POST", "/api/v1/session", { email, password, client: `Sondage desktop ${app.getVersion()}` });
  if (!["fellow", "heir", "historian"].includes(data.user.role)) throw new Error("Sondage Studio is for Speakers and Certified Legacy Scholars.");
  store.writeSecret("auth", { token: data.token, user: data.user });
  return data.user;
});
// A Speaker signs in with the one-time setup code their CLS gives them (no password to
// remember). Helpers and staff still use email and password.
handle("auth:pair", async ({ serverUrl, code }) => {
  if (serverUrl) store.writeConfig({ serverUrl: serverUrl.replace(/\/+$/, "") });
  const data = await api("POST", "/api/v1/pair", { code: String(code || "").replace(/[^0-9a-z]/gi, "").toUpperCase(), client: `Sondage desktop ${app.getVersion()} on ${os.hostname()}` });
  store.writeSecret("auth", { token: data.token, user: data.user });
  return data.user;
});
handle("auth:signOut", async () => {
  await api("DELETE", "/api/v1/session").catch(() => {});
  store.deleteSecret("auth");
  return true;
});
handle("api", ({ method = "GET", path: p, body }) => api(method, p, body));
// Raw bytes from the web app (a voice note in the journal), with the same sign-in.
handle("api:bytes", async ({ path: p }) => {
  if (!String(p).startsWith("/api/")) throw new Error("Not an API address");
  const { serverUrl } = store.config();
  const auth = store.readSecret("auth");
  const res = await fetch(serverUrl + p, { headers: auth ? { Authorization: `Bearer ${auth.token}` } : {} });
  if (!res.ok) throw new Error(`The Sondage server answered ${res.status}`);
  return { type: res.headers.get("content-type") || "application/octet-stream", bytes: new Uint8Array(await res.arrayBuffer()) };
});
handle("cable:url", () => {
  const { serverUrl } = store.config();
  const auth = store.readSecret("auth");
  return `${serverUrl.replace(/^http/, "ws")}/cable?token=${encodeURIComponent(auth?.token || "")}`;
});

// ---------------------------------------------------------------- keys

function fellowKeys() {
  const k = store.readSecret("fellow-keys");
  if (!k) throw new Error("This computer has no Fellow key yet");
  return k;
}
// Keys that open recordings on this computer: the Fellow's own, plus any a family
// member received after a Fellow's death (only the unlocking half is kept).
function openingKeys() {
  const own = store.readSecret("fellow-keys")?.ageIdentity;
  const inherited = (store.readSecret("inherited-keys") || []).map((k) => k.ageIdentity);
  const all = [own, ...inherited].filter(Boolean);
  if (!all.length) throw new Error("This computer has no key to open recordings yet");
  return all;
}
handle("keys:inherited", () => (store.readSecret("inherited-keys") || []).map(({ fellowId, fellowName, ageRecipient, receivedAt }) => ({ fellowId, fellowName, ageRecipient, receivedAt })));

handle("keys:status", () => {
  const k = store.readSecret("fellow-keys");
  return k ? { hasKeys: true, signingPublicKey: k.signingPublicKey, ageRecipient: k.ageRecipient, fingerprint: keys.fingerprint(k.signingPublicKey), createdAt: k.createdAt } : { hasKeys: false };
});
// Four safety copies: the Fellow, two family members, and Sondage. Any two rebuild the key.
const SAFETY = { shares: 4, threshold: 2 };
const pieceHex = (share) => share.replace(/^SONDAGE-\d+[\s:]+/i, "").replace(/\s+/g, "").toUpperCase();
const pieceSha256 = (share) => crypto.createHash("sha256").update(Buffer.from(pieceHex(share), "hex")).digest("hex");

handle("keys:create", async () => {
  if (store.readSecret("fellow-keys")) throw new Error("A key already exists on this computer");
  const k = await keys.generateFellowKeys();
  // Made once and kept, so re-sent emails match the ones family already hold.
  k.recoveryShares = await keys.splitForRecovery(k, SAFETY);
  store.writeSecret("fellow-keys", k);
  return { ...keys.publicPart(k), fingerprint: keys.fingerprint(k.signingPublicKey) };
});

// contacts: [{ name, email, role: "self" | "family" }] — the first three safety copies, in order.
// Sondage receives the fourth copy, and only a fingerprint of the others.
handle("keys:register", async ({ contacts }) => {
  const k = fellowKeys();
  // Keys made by an earlier version of the app had a different set of copies: make the four now.
  if ((k.recoveryShares || []).length !== SAFETY.shares) {
    k.recoveryShares = await keys.splitForRecovery(k, SAFETY);
    store.writeSecret("fellow-keys", k);
  }
  const shares = k.recoveryShares;
  if (!Array.isArray(contacts) || contacts.length !== 3) throw new Error("Please fill in all three people.");
  k.safetyContacts = contacts.map((c, i) => ({ name: c.name.trim(), email: c.email.trim(), role: c.role, index: i }));
  store.writeSecret("fellow-keys", k);
  return api("PUT", "/api/v1/keys", {
    signing_public_key: k.signingPublicKey,
    age_recipient: k.ageRecipient,
    sondage_share: pieceHex(shares[3]),
    safety_contacts: k.safetyContacts.map((c) => ({ name: c.name, email: c.email, role: c.role, piece_sha256: pieceSha256(shares[c.index]) })),
  });
});

handle("keys:contacts", () => (fellowKeys().safetyContacts || []).map(({ name, email, role }) => ({ name, email, role })));

// Opens the Fellow's own email app with a safety email ready to send. It goes from
// them, never through Sondage, so Sondage never sees anyone else's safety copy.
handle("keys:mail", async ({ index, fellowName }) => {
  const k = fellowKeys();
  const c = (k.safetyContacts || [])[index];
  if (!c) throw new Error("Unknown safety contact");
  const link = `${store.config().serverUrl}/safety#${pieceHex(k.recoveryShares[index])}`;
  const me = fellowName.split(" ")[0];
  const subject = "My Sondage safety copy";
  const body = c.role === "self"
    ? `This email holds my own safety copy of the key to my Sondage recordings. On its own it can't open anything.\n\nKeep this email. If I ever lose access to my recordings, Sondage will email me, and I'll click this link:\n\n${link}\n`
    : `Hi ${c.name.split(" ")[0]},\n\nI'm recording my life story with Sondage. This email holds one of four safety copies of the key to my recordings. On its own it can't open anything.\n\nPlease keep this email. If I ever lose access to my recordings, Sondage will email you. Before you click anything, please call me on a number you already have to check it's really me asking. If it is, click this link:\n\n${link}\n\nIf anyone else asks you for this email or this link, don't share it. You don't need to do anything now. Thank you!\n\n${me}\n`;
  const url = `mailto:${encodeURIComponent(c.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  if (process.env.SONDAGE_MAIL_LOG) {
    // Automated tests: record the email instead of opening a mail app.
    await fsp.appendFile(process.env.SONDAGE_MAIL_LOG, JSON.stringify({ to: c.email, role: c.role, subject, body, link }) + "\n");
  } else {
    await shell.openExternal(url);
  }
  return true;
});

// Typed-in or pasted safety copies (a fallback when email isn't available).
handle("keys:restore", async ({ shares, expectedPublicKey }) => {
  const k = await keys.restoreFromShares(shares);
  // Copies from two different sets combine into a key that belongs to nobody.
  if (expectedPublicKey && k.signingPublicKey !== expectedPublicKey) {
    throw new Error("These safety copies don't restore the key for your account. Check that both belong to you.");
  }
  store.writeSecret("fellow-keys", k);
  return { ...keys.publicPart(k), fingerprint: keys.fingerprint(k.signingPublicKey) };
});
handle("keys:shares", async () => fellowKeys().recoveryShares || []);

// ---------------------------------------------------------------- recovery on a new computer
//
// This computer makes a one-time key and asks Sondage to start a recovery. Each
// person who approves encrypts their safety copy to that one-time key, so the copies
// only ever come together here. Sondage's copy and one other are needed; nothing
// arrives until Sondage has phoned the Fellow and released its own.

handle("recovery:start", async () => {
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  const r = await api("POST", "/api/v1/recoveries", { recipient, client: `Sondage app on ${os.hostname()}` });
  store.writeSecret("recovery", { id: r.id, identity });
  return r;
});

handle("recovery:status", async () => {
  const saved = store.readSecret("recovery");
  if (!saved) return null;
  const r = await api("GET", `/api/v1/recoveries/${saved.id}`);
  if (r.status !== "pending") {
    store.deleteSecret("recovery");
    return { ...r, done: false };
  }
  const pieces = [];
  for (const p of r.pieces) {
    try {
      const d = new Decrypter();
      d.addIdentity(saved.identity);
      pieces.push(await d.decrypt(Uint8Array.from(Buffer.from(p.encrypted_piece, "base64")), "text"));
    } catch {}
  }
  if (r.sondage.piece) pieces.push(r.sondage.piece);
  const summary = { status: r.status, contacts: r.contacts, sondage: { released: r.sondage.released }, release_after: r.release_after, pieces: pieces.length };
  if (pieces.length < 2) return { ...summary, done: false };

  // Try pairs until one rebuilds the key registered for this account.
  const me = await api("GET", "/api/v1/me");
  const expected = me.fellow?.signing_public_key;
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      try {
        const k = await keys.restoreFromShares([pieces[i], pieces[j]]);
        if (expected && k.signingPublicKey !== expected) continue;
        store.writeSecret("fellow-keys", k);
        store.deleteSecret("recovery");
        await api("POST", `/api/v1/recoveries/${saved.id}/complete`).catch(() => {});
        return { ...summary, done: true, fingerprint: keys.fingerprint(k.signingPublicKey) };
      } catch {}
    }
  }
  return { ...summary, done: false, problem: "The safety copies received so far don't fit together. Sondage has been told." };
});
// ---------------------------------------------------------------- after a Fellow's death
// The heir's computer makes a one-time key; the heir's safety copy and the unlocking
// half of Sondage's are locked to it, and come together only here. Only the unlocking
// key is rebuilt and it must match the Fellow's registered one: an heir can open and
// listen, never sign as the Fellow.
handle("inherit:start", async ({ claimId }) => {
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  const r = await api("POST", `/api/v1/inheritances/${claimId}/recovery`, { recipient, client: `Sondage app on ${os.hostname()}` });
  store.writeSecret(`inherit-${claimId}`, { recoveryId: r.id, identity });
  return { id: r.id, status: r.status, release_after: r.release_after };
});
handle("inherit:status", async ({ claimId }) => {
  const saved = store.readSecret(`inherit-${claimId}`);
  if (!saved) return null;
  const r = await api("GET", `/api/v1/inheritances/${claimId}/recovery/${saved.recoveryId}`);
  const summary = { status: r.status, approvedByYou: r.approved_by_you, sondageReleased: r.sondage.released, releaseAfter: r.release_after };
  if (r.status !== "pending") {
    if (r.status !== "complete") store.deleteSecret(`inherit-${claimId}`);
    return { ...summary, done: false };
  }
  const pieces = [];
  for (const p of r.pieces) {
    try {
      const d = new Decrypter();
      d.addIdentity(saved.identity);
      pieces.push(await d.decrypt(Uint8Array.from(Buffer.from(p.encrypted_piece, "base64")), "text"));
    } catch {}
  }
  if (r.sondage.piece) pieces.push(r.sondage.piece);
  if (pieces.length < 2) return { ...summary, pieces: pieces.length, done: false };
  const { inheritances } = await api("GET", "/api/v1/inheritances");
  const claim = inheritances.find((c) => c.id === claimId);
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      try {
        // Only the unlocking key is rebuilt. Sondage releases just the unlocking half of
        // its copy to an heir, so the signing key can't be rebuilt here even briefly.
        const k = await keys.restoreUnlockingKey([pieces[i], pieces[j]]);
        if (k.ageRecipient !== claim.fellow.age_recipient) continue;
        const list = (store.readSecret("inherited-keys") || []).filter((x) => x.fellowId !== claim.fellow.id);
        list.push({ fellowId: claim.fellow.id, fellowName: claim.fellow.name, ageIdentity: k.ageIdentity, ageRecipient: k.ageRecipient, receivedAt: new Date().toISOString() });
        store.writeSecret("inherited-keys", list);
        store.deleteSecret(`inherit-${claimId}`);
        await api("POST", `/api/v1/inheritances/${claimId}/recovery/${saved.recoveryId}/complete`).catch(() => {});
        return { ...summary, done: true };
      } catch {}
    }
  }
  return { ...summary, done: false, problem: "The safety copies received so far don't fit together. Sondage has been told." };
});

handle("recovery:cancel", () => {
  store.deleteSecret("recovery");
  return true;
});

// ---------------------------------------------------------------- recording

async function rec(id) {
  if (!sessions.has(id)) sessions.set(id, await RecordingSession.open(store.stagingRoot(), id));
  return sessions.get(id);
}
handle("rec:open", async ({ sessionId, meta }) => {
  const s = await RecordingSession.open(store.stagingRoot(), sessionId, meta);
  sessions.set(String(sessionId), s);
  s.log("fellow", "joined", meta?.title);
  await s.save();
  return s.trackStatus();
});
handle("rec:log", async ({ sessionId, actor, action, detail }) => {
  const s = await rec(String(sessionId));
  s.log(actor, action, detail);
  await s.save();
  return true;
});
handle("rec:track", async ({ sessionId, track }) => (await rec(String(sessionId))).ensureTrack(track).then(() => true));
handle("rec:chunk", async ({ sessionId, trackId, index, bytes, expectedSha256, sampleStart, sampleCount }) => {
  const s = await rec(String(sessionId));
  return s.writeChunk(trackId, index, bytes, { expectedSha256, sampleStart, sampleCount });
});
handle("rec:endTrack", async ({ sessionId, trackId, summary }) => (await rec(String(sessionId))).endTrack(trackId, summary).then(() => true));
handle("rec:status", async ({ sessionId }) => (await rec(String(sessionId))).trackStatus());
handle("rec:discard", async ({ sessionId }) => {
  const s = await rec(String(sessionId));
  await fsp.rm(s.dir, { recursive: true, force: true });
  sessions.delete(String(sessionId));
  return true;
});

handle("rec:manifest", async ({ sessionId, context }) => {
  const s = await rec(String(sessionId));
  const k = fellowKeys();
  const timeline = await api("GET", "/api/v1/fellow/timeline").catch(() => null);
  const built = await s.buildManifest({
    ...context,
    capsuleId: context.capsuleId || crypto.randomUUID(),
    fellow: { ...context.fellow, signingPublicKey: k.signingPublicKey, ageRecipient: k.ageRecipient },
    timeline,
    timestampAuthority: store.config().tsaUrl || null,
    software: { app: "Sondage desktop", version: app.getVersion(), electron: process.versions.electron, chromium: process.versions.chrome, os: `${process.platform} ${process.arch}` },
  });
  return { manifestText: built.manifestText, manifestSha256: built.manifestSha256, capsuleId: built.manifest.capsuleId };
});

handle("rec:seal", async ({ sessionId, historianSignature, historianPublicKey }) => {
  const s = await rec(String(sessionId));
  const c = store.config();
  const result = await s.seal({ fellowKeys: fellowKeys(), historianSignature, historianPublicKey, vaultDir: c.vaultDir, tsaUrl: c.tsaUrl || null });
  sessions.delete(String(sessionId));
  return result;
});

// ---------------------------------------------------------------- File Away
//
// When the recorder stops (at 44 minutes, or the Speaker pressed Stop and chose to
// file): each side becomes a raw file and a working mix (Broadcast WAVE, 24-bit,
// 48 kHz); the CLS's metadata and technical manifest come down from Sondage; the
// records are written; everything goes into a BagIt bag in sip/, then into the
// Speaker's archive (aip/) as a new version of its object. Then a copy goes to every
// other destination, and each is checked file by file (SHA-512). Only when every
// destination passes does Studio say it's saved, and clear its staging. Each step is
// reported to the window as it happens.

const deliverProgress = (msg) => BrowserWindow.getAllWindows()[0]?.webContents.send("deliver:progress", msg);
const aipOf = (root) => path.join(root, "sondage-archive", "aip");
const sipOf = (root) => path.join(root, "sondage-archive", "sip");

// What the CLS entered for this cassette (Establish Metadata), and their PDF.
async function cassetteMetadata(cassetteId) {
  const meta = await api("GET", `/api/v1/cassettes/${cassetteId}/metadata`);
  let pdf = null;
  if (meta.technical_manifest) {
    const res = await fetch(`${store.config().serverUrl}/api/v1/cassettes/${cassetteId}/technical_manifest`, { headers: { Authorization: `Bearer ${store.readSecret("auth")?.token}` } });
    if (res.ok) pdf = Buffer.from(await res.arrayBuffer());
  }
  return { meta, pdf };
}

// cassette: { id, type: "capsule"|"season"|"solo", episode, sitting }
// person: { surname, given } (the Speaker's names, for the file names)
// sides: [{ side, startedAt, endedAt }] from the recorder; pauses: [{ side, from, to, how }]
handle("rec:file", async ({ sessionId, cassette, person, startedAt, endedAt, sides: times = [], pauses = [], people = {}, endedReason = "completed" }) => {
  const s = await rec(String(sessionId));
  const type = normalType(cassette.type);
  const solo = type === "solo";
  const root = store.config().archiveDir;
  const object = await objectId({ aipRoot: aipOf(root), person: personSlug(person), type, date: startedAt });
  const names = sittingNames({ object, type, episode: cassette.episode, sitting: cassette.sitting, date: startedAt });
  const groups = groupSides(s.state.tracks).filter((g) => g.fellowAudio.length);
  if (!groups.length) throw new Error("Nothing was recorded on this computer.");
  deliverProgress({ step: "arrived", sides: groups.length, scholar: groups.some((g) => g.scholarAudio.length) });

  const work = path.join(s.dir, "filing");
  await fsp.mkdir(work, { recursive: true });
  const files = []; // { src, logical, sha512, bytes, side, what }
  const sides = [];
  for (const g of groups) {
    const L = String.fromCharCode(64 + g.side);
    deliverProgress({ step: "saving", side: L });
    const rawFile = path.join(work, names.raw(g.side));
    const mixFile = path.join(work, names.mix(g.side));
    const facts = await writeSide({
      fellowTracks: g.fellowAudio, scholarTracks: g.scholarAudio, solo, chunkFile: (t, c) => s.chunkPath(t.id, c.index), rawFile, mixFile,
      bext: bextFor({ names, sideNumber: g.side, startedAt, people: { speaker: people.fellow || "the Speaker", cls: people.scholar || "the CLS" }, solo }),
    });
    files.push({ src: rawFile, logical: names.raw(g.side), name: path.basename(rawFile), sha512: facts.raw.sha512, bytes: facts.raw.bytes, side: g.side, what: solo ? `Side ${L}, raw: the Speaker alone, as recorded` : `Side ${L}, raw: left the Speaker, right the CLS, as recorded` });
    files.push({ src: mixFile, logical: names.mix(g.side), name: path.basename(mixFile), sha512: facts.mix.sha512, bytes: facts.mix.bytes, side: g.side, what: `Side ${L}, working mix: centred, peak -1 dBFS` });
    const when = times.find((x) => Number(x.side) === g.side) || {};
    sides.push({ side: g.side, startedAt: when.startedAt, endedAt: when.endedAt, raw: names.raw(g.side), mix: names.mix(g.side), facts, tracks: [...g.fellowAudio, ...(solo ? [] : g.scholarAudio)] });
  }

  // The CLS's metadata and technical manifest (fetched now; filed later if offline).
  deliverProgress({ step: "metadata" });
  const write = async (logical, text) => {
    const p = path.join(work, logical);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, text);
    files.push({ src: p, logical, name: path.basename(p), sha512: await sha512File(p), bytes: (await fsp.stat(p)).size });
  };
  let metadataPending = false;
  try {
    const { meta, pdf } = await cassetteMetadata(cassette.id);
    await write(names.metadata, JSON.stringify({ ...meta.fields, conducted: { started_at: new Date(startedAt).toISOString(), ended_at: new Date(endedAt).toISOString() }, technical_manifest: pdf ? path.basename(names.technicalManifest) : null }, null, 2) + "\n");
    if (pdf) await write(names.technicalManifest, pdf);
  } catch (err) {
    metadataPending = true;
    console.warn("metadata not available yet", err);
  }
  await write(names.sondageManifest, sondageManifest({ object, solo }));
  deliverProgress({ step: "report" });
  const report = await audioReport({ label: names.label, solo, sides: sides.map((x) => ({ side: `Side ${String.fromCharCode(64 + x.side)}`, file: path.join(work, x.raw), tracks: x.tracks })) });
  await write(names.report, JSON.stringify(report, null, 2) + "\n");
  const record = sittingRecord({ names, episode: cassette.episode, startedAt, endedAt, sides, endedReason, solo, pauses });
  await write(names.record, JSON.stringify(record, null, 2) + "\n");
  const inv = await import("../core/ocfl.js").then((m) => m.readInventory(path.join(aipOf(root), object)));
  const version = `v${inv ? Number(inv.head.slice(1)) + 1 : 1}`;
  await write(names.premis, premisXml({
    sitting: { object, entity: `${object}/${names.base}`, label: names.label, solo, startedAt, endedAt, sides: times },
    files: files.map((f) => ({ ...f })), people, tracks: Object.values(s.state.tracks), filedAt: new Date().toISOString(), version,
    software: { app: "Sondage Studio", version: app.getVersion(), electron: process.versions.electron, os: `${process.platform} ${process.arch}` },
  }));

  // SIP (a BagIt bag) → AIP (a new version of the object).
  deliverProgress({ step: "filing" });
  const bag = await makeBag({ sipRoot: sipOf(root), names, files, info: { "External-Description": names.label } });
  const placed = await ingestBag({ aipRoot: aipOf(root), names, bag });
  await fsp.rm(s.dir, { recursive: true, force: true });
  sessions.delete(String(sessionId));

  // Every other destination, each checked.
  const copies = await copyToDestinations(root, object);
  const allOk = copies.every((c) => c.ok);
  if (allOk) await fsp.rm(bag, { recursive: true, force: true }); // staging cleared only when every destination passed
  queue([
    ...(cassette.id ? [{ kind: "filed", cassetteId: cassette.id, started_at: new Date(startedAt).toISOString(), ended_at: new Date(endedAt).toISOString(), ended_reason: endedReason, verdict: report.verdict, destinations: copies.map((c) => ({ label: c.label, ok: c.ok })) }] : []),
    ...(metadataPending && cassette.id ? [{ kind: "metadata", cassetteId: cassette.id, object, type, episode: cassette.episode, sitting: cassette.sitting, startedAt, endedAt }] : []),
  ]);
  store.writeConfig({ lastSitting: { object, label: names.label, at: new Date().toISOString(), saved: allOk } });
  return {
    object, label: names.label, version: placed.version, saved: allOk, metadataPending, report: { verdict: report.verdict },
    files: Object.keys(placed.files).filter((l) => l.includes(names.base)).map((l) => path.basename(l)),
    durationSeconds: record.duration_seconds,
    sides: sides.map((x) => ({ side: x.side, raw: path.basename(x.raw), sha512: x.facts.raw.sha512, durationSeconds: x.facts.durationSeconds })),
    destinations: [{ label: destinationLabel(root), path: root, kind: storageKind(root, syncFolders()), ok: true, primary: true }, ...copies],
  };
});

// Metadata the CLS hadn't entered (or that couldn't be fetched) when a recording was
// filed: added to the archive as a later version of the same object, then copied.
async function fileLateMetadata(item) {
  const root = store.config().archiveDir;
  const names = sittingNames({ object: item.object, type: item.type, episode: item.episode, sitting: item.sitting, date: item.startedAt });
  const { meta, pdf } = await cassetteMetadata(item.cassetteId);
  const tmp = path.join(app.getPath("temp"), `sondage-meta-${crypto.randomUUID()}`);
  const files = [];
  const write = async (logical, data) => {
    const p = path.join(tmp, logical);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, data);
    files.push({ src: p, logical, sha512: await sha512File(p), bytes: (await fsp.stat(p)).size });
  };
  await write(names.metadata, JSON.stringify({ ...meta.fields, conducted: { started_at: new Date(item.startedAt).toISOString(), ended_at: new Date(item.endedAt).toISOString() }, technical_manifest: pdf ? path.basename(names.technicalManifest) : null, filed_later: true }, null, 2) + "\n");
  if (pdf) await write(names.technicalManifest, pdf);
  const bag = await makeBag({ sipRoot: sipOf(root), names: { ...names, base: `${names.base}_metadata` }, files });
  await ingestBag({ aipRoot: aipOf(root), names, bag });
  const copies = await copyToDestinations(root, item.object);
  if (copies.every((c) => c.ok)) await fsp.rm(bag, { recursive: true, force: true });
  await fsp.rm(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------------- destinations
//
// Stephen: at least three destinations, on at least two kinds of storage (this
// computer, a cloud, a drive), one of them the Family Liaison's. The Speaker names
// them once and confirms them before every recording. The first is where the archive
// is filed; every other one gets an exact copy, checked.

const destinationLabel = (dir) => syncedBy(dir)?.label ? `${syncedBy(dir).label}` : storageKind(dir, syncFolders()) === "drive" ? path.basename(path.dirname(dir)) || dir : "This computer";

async function copyToDestinations(root, object) {
  const out = [];
  for (const dest of store.config().mirrors || []) {
    deliverProgress({ step: "copy", to: dest.label || dest.path });
    try {
      const r = await mirrorObject({ from: aipOf(root), to: aipOf(dest.path), id: object });
      out.push({ ...dest, kind: storageKind(dest.path, syncFolders()), ok: true, copied: r.copied, checked: r.files, at: new Date().toISOString() });
      deliverProgress({ step: "copied", to: dest.label || dest.path, ok: true });
    } catch (err) {
      out.push({ ...dest, kind: storageKind(dest.path, syncFolders()), ok: false, error: String(err.message || err), at: new Date().toISOString() });
      deliverProgress({ step: "copied", to: dest.label || dest.path, ok: false, error: String(err.message || err) });
    }
  }
  store.writeConfig({ mirrorStatus: { ...(store.config().mirrorStatus || {}), ...Object.fromEntries(out.map((d) => [d.path, { ok: d.ok, at: d.at, error: d.error || null }])) } });
  return out;
}

// Retry copies that didn't make it (a drive that was unplugged), then clear any staging
// left behind once every destination has everything.
handle("destinations:retry", async () => {
  const root = store.config().archiveDir;
  const objects = (await listObjects(aipOf(root)).catch(() => [])).map((d) => path.basename(d));
  const results = [];
  for (const o of objects) results.push(...(await copyToDestinations(root, o)));
  if (results.every((r) => r.ok)) await fsp.rm(sipOf(root), { recursive: true, force: true }).catch(() => {});
  return results;
});

// ---------------------------------------------------------------- the archive, checked over time
//
// OAIS asks that an archive keep checking what it holds. Every day (and at start), the app
// recomputes the SHA-512 of every file in the Senior Fellow's archive and compares it
// with the inventory. The result shows in Help; a problem shows on the home screen.
let checking = null;
async function checkArchive() {
  if (checking) return checking;
  checking = (async () => {
    const objects = await listObjects(aipOf(store.config().archiveDir)).catch(() => []);
    const results = [];
    for (const dir of objects) results.push({ id: path.basename(dir), ...(await verifyObject(dir)) });
    const summary = { at: new Date().toISOString(), objects: results.length, files: results.reduce((n, r) => n + r.files, 0), ok: results.every((r) => r.ok), problems: results.flatMap((r) => r.problems.map((p) => `${r.id}: ${p}`)).slice(0, 20) };
    store.writeConfig({ lastArchiveCheck: summary });
    return summary;
  })();
  try {
    return await checking;
  } finally {
    checking = null;
  }
}
handle("archive:check", () => checkArchive());
handle("archive:lastCheck", () => store.config().lastArchiveCheck || null);
app.whenReady().then(() => {
  setTimeout(() => checkArchive().catch(() => {}), 20 * 1000);
  setInterval(() => checkArchive().catch(() => {}), 24 * 60 * 60 * 1000);
});

// ---------------------------------------------------------------- where Sittings are filed
//
// The simplest cloud copy: file Sittings inside a folder that Google Drive (or
// Dropbox, OneDrive, iCloud Drive) already keeps in step. Their app uploads it.

const syncFolders = () => detectSyncFolders({ home: process.env.SONDAGE_HOME || app.getPath("home") });
function syncedBy(dir) {
  const f = syncedFolder(dir, syncFolders());
  return f ? { kind: f.kind, label: f.label, path: f.path } : null;
}
handle("folder:status", () => {
  const { archiveDir, mirrors = [], mirrorStatus = {}, destinationsConfirmedAt = null } = store.config();
  const folders = syncFolders();
  const primary = { path: archiveDir, label: destinationLabel(archiveDir), kind: storageKind(archiveDir, folders), reachable: !!archiveDir && fs.existsSync(archiveDir), primary: true, synced: syncedBy(archiveDir) };
  const rest = mirrors.map((m) => ({ ...m, label: syncedBy(m.path)?.label || m.label, kind: storageKind(m.path, folders), reachable: fs.existsSync(m.path), synced: syncedBy(m.path), last: mirrorStatus[m.path] || null }));
  return { archiveDir, synced: primary.synced, options: folders, chosen: !!store.config().folderChosen, destinations: [primary, ...rest], mirrors: rest, confirmedAt: destinationsConfirmedAt };
});
// The Speaker confirms their destinations before each recording.
handle("folder:confirm", () => {
  store.writeConfig({ destinationsConfirmedAt: new Date().toISOString() });
  return true;
});
// Which destination is the Family Liaison's (one of them must be).
handle("folder:setLiaison", ({ path: p }) => {
  store.writeConfig({ mirrors: (store.config().mirrors || []).map((m) => ({ ...m, liaison: m.path === p })) });
  return true;
});
// Another place the archive is copied to (a synced folder or an external drive).
function addMirror(root, label) {
  const dir = path.basename(root) === "vault" ? root : path.join(root, "vault");
  if (path.resolve(dir) === path.resolve(store.config().archiveDir || "")) throw new Error("That's where recordings are already filed. Choose a different place.");
  fs.mkdirSync(dir, { recursive: true });
  const mirrors = (store.config().mirrors || []).filter((m) => m.path !== dir);
  mirrors.push({ path: dir, label: label || syncedBy(dir)?.label || path.basename(root) });
  store.writeConfig({ mirrors });
  return mirrors;
}
handle("folder:addMirror", async ({ root } = {}) => {
  if (root) {
    if (!syncFolders().some((f) => f.path === root)) throw new Error("That folder isn't one this computer keeps in step with the cloud.");
    return addMirror(root);
  }
  const pick = await dialog.showOpenDialog({ title: "Choose another place to keep a copy (a drive or a synced folder)", properties: ["openDirectory", "createDirectory"] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  return addMirror(pick.filePaths[0]);
});
handle("folder:removeMirror", ({ path: p }) => {
  store.writeConfig({ mirrors: (store.config().mirrors || []).filter((m) => m.path !== p) });
  return true;
});
// Sittings go in a "vault" folder inside the one chosen (Stephen's layout starts there).
function useFolder(root) {
  const archiveDir = path.basename(root) === "vault" ? root : path.join(root, "vault");
  fs.mkdirSync(archiveDir, { recursive: true });
  store.writeConfig({ archiveDir, folderChosen: true });
  return { archiveDir, synced: syncedBy(archiveDir) };
}
handle("folder:use", ({ root }) => {
  if (!syncFolders().some((f) => f.path === root)) throw new Error("That folder isn't one this computer keeps in step with the cloud.");
  return useFolder(root);
});
handle("folder:useComputer", () => useFolder(path.join(app.getPath("desktop"), "vault")));
handle("folder:choose", async () => {
  const pick = await dialog.showOpenDialog({ title: "Choose where Sittings are kept", properties: ["openDirectory", "createDirectory"] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  return useFolder(pick.filePaths[0]);
});

// ---------------------------------------------------------------- Unplug

// The last step: Studio closes itself.
handle("app:unplug", () => {
  setTimeout(() => app.quit(), 1200);
  return true;
});

// ---------------------------------------------------------------- the CLS's side of the interview
//
// "Log on to interview": the CLS's room opens in its own Studio window, signed in with a
// one-time link from Sondage, so the CLS never types a password there.
handle("cls:openRoom", async ({ meetingId }) => {
  const { url } = await api("POST", "/api/v1/web_login", { meeting_id: meetingId });
  const part = session.fromPartition("persist:cls-room");
  part.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "media"));
  part.setPermissionCheckHandler((_wc, permission) => permission === "media");
  const win = new BrowserWindow({ width: 1280, height: 860, title: "Sondage Studio · Interview", backgroundColor: "#f6f3ec", webPreferences: { partition: "persist:cls-room", contextIsolation: true, sandbox: true } });
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:/.test(u)) shell.openExternal(u);
    return { action: "deny" };
  });
  await win.loadURL(url);
  return true;
});

// Buying cassettes happens on Stripe's own page, in the person's browser.
handle("cls:checkout", async ({ quantity }) => {
  const { url } = await api("POST", "/api/v1/cassettes/checkout", { quantity });
  await shell.openExternal(url);
  return true;
});

// The technical manifest PDF, chosen on this computer, sent with the metadata form.
handle("cls:pickPdf", async () => {
  const pick = await dialog.showOpenDialog({ title: "Choose the technical manifest (PDF)", properties: ["openFile"], filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  const file = pick.filePaths[0];
  const buf = await fsp.readFile(file);
  if (buf.subarray(0, 5).toString("ascii") !== "%PDF-") throw new Error("That file isn't a PDF.");
  if (buf.length > 20 * 1024 * 1024) throw new Error("That PDF is over 20 MB.");
  return { name: path.basename(file), base64: buf.toString("base64"), bytes: buf.length };
});

// ---------------------------------------------------------------- outbox: cloud copies and emails, retried

function queue(items) {
  if (!items.length) return;
  store.writeConfig({ outbox: [...(store.config().outbox || []), ...items.map((i) => ({ ...i, id: crypto.randomUUID(), queuedAt: new Date().toISOString() }))] });
}
const notify = (msg) => BrowserWindow.getAllWindows()[0]?.webContents.send("outbox:progress", msg);

let flushing = null;
async function flushOutbox() {
  if (flushing) return flushing;
  flushing = (async () => {
    const results = [];
    for (const item of [...(store.config().outbox || [])]) {
      try {
        if (item.kind === "filed") {
          // Sondage sends the filing confirmation (to the Speaker, copied to the Family
          // Liaison) and deletes its copy of the cassette's metadata.
          await api("POST", `/api/v1/cassettes/${item.cassetteId}/filed`, { started_at: item.started_at, ended_at: item.ended_at, ended_reason: item.ended_reason, verdict: item.verdict, destinations: item.destinations });
        } else if (item.kind === "metadata") {
          await fileLateMetadata(item);
        }
        store.writeConfig({ outbox: (store.config().outbox || []).filter((x) => x.id !== item.id) });
        results.push({ id: item.id, kind: item.kind, label: item.label, ok: true });
        notify({ id: item.id, label: item.label, kind: item.kind, ok: true });
      } catch (err) {
        results.push({ id: item.id, kind: item.kind, label: item.label, ok: false, full: !!err.full, error: String(err.message || err) });
        notify({ id: item.id, label: item.label, kind: item.kind, ok: false, full: !!err.full, error: String(err.message || err) });
      }
    }
    return results;
  })();
  try {
    return await flushing;
  } finally {
    flushing = null;
  }
}
handle("outbox:flush", () => flushOutbox());
handle("outbox:status", () => store.config().outbox || []);
// Anything left over (offline, asleep) goes out on its own every few minutes.
app.whenReady().then(() => setInterval(() => flushOutbox().catch(() => {}), 5 * 60 * 1000));

// ---------------------------------------------------------------- vault

handle("vault:list", async () => {
  const { vaultDir } = store.config();
  let names = [];
  try {
    names = await fsp.readdir(vaultDir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.filter((x) => x.endsWith(".receipt.json"))) {
    try {
      const r = await readReceipt(path.join(vaultDir, n));
      const capsulePath = path.join(vaultDir, r.capsuleFile);
      const present = await fsp.stat(capsulePath).then(() => true, () => false);
      out.push({ ...r, receiptPath: path.join(vaultDir, n), capsulePath, present });
    } catch {}
  }
  return out.sort((a, b) => b.sealedAt.localeCompare(a.sealedAt));
});
handle("vault:verify", async ({ capsulePath, receiptPath }) => {
  const receipt = await readReceipt(receiptPath);
  const matches = await checkAgainstReceipt(capsulePath, receipt);
  // The Fellow's own capsules are checked against the key on this computer, not just the
  // receipt beside the file. An heir's inherited ones fall back to their receipt.
  const own = store.readSecret("fellow-keys");
  const expected = expectedFromReceipt(receipt);
  if (own && (receipt.encryptedTo || []).includes(own.ageRecipient)) expected.fellowKey = own.signingPublicKey;
  const r = await openAndVerify(capsulePath, openingKeys(), { expected });
  await r.cleanup();
  return { ok: matches && r.ok, checks: [{ name: "Sealed file matches its receipt", ok: matches }, ...r.checks] };
});
handle("vault:openCopy", async ({ capsulePath }) => {
  const pick = await dialog.showOpenDialog({ title: "Choose a folder for an opened copy", properties: ["openDirectory", "createDirectory"] });
  if (pick.canceled || !pick.filePaths[0]) return null;
  const dest = path.join(pick.filePaths[0], path.basename(capsulePath).replace(/\.capsule\.age$/, ""));
  await fsp.mkdir(dest, { recursive: true });
  const r = await openAndVerify(capsulePath, openingKeys(), { keepDir: dest });
  shell.showItemInFolder(path.join(dest, "v1", "content", "manifest.json"));
  return { dest, ok: r.ok };
});
handle("vault:reveal", ({ file }) => shell.showItemInFolder(file));

// A paper certificate: whose keys sealed it, and the fingerprint of what they signed.
handle("vault:certificate", async ({ receiptPath }) => {
  const receipt = await readReceipt(receiptPath);
  const html = certificateHtml(receipt);
  const file = receiptPath.replace(/\.receipt\.json$/, ".certificate.html");
  await fsp.writeFile(file, html);
  const win = new BrowserWindow({ width: 820, height: 1000, show: true, title: "Sondage certificate", webPreferences: { javascript: false, sandbox: true } });
  await win.loadFile(file);
  win.webContents.print({}, () => {});
  return { file };
});
handle("vault:listen", async ({ capsulePath }) => {
  const id = crypto.createHash("sha256").update(capsulePath).digest("hex").slice(0, 16);
  const dir = path.join(listenRoot, id);
  if (!fs.existsSync(path.join(dir, "v1", "content", "manifest.json"))) {
    await fsp.mkdir(dir, { recursive: true });
    const r = await openAndVerify(capsulePath, openingKeys(), { keepDir: dir });
    if (!r.manifest) throw new Error("This recording couldn't be opened.");
  }
  const manifest = JSON.parse(await fsp.readFile(path.join(dir, "v1", "content", "manifest.json"), "utf8"));
  const order = (t) => (t.kind === "audio" ? 0 : 1) * 10 + (t.role === "fellow" ? 0 : 1);
  // Each part starts at the moment it was recorded, so parts play in order, not on top of each other.
  const starts = manifest.tracks.map((t) => Date.parse(t.recording?.startedAt || "")).filter((n) => !Number.isNaN(n));
  const t0 = starts.length ? Math.min(...starts) : 0;
  const tracks = manifest.tracks.slice().sort((a, b) => order(a) - order(b)).map((t) => {
    const st = Date.parse(t.recording?.startedAt || "");
    return { url: `sondage-media://${id}/v1/content/${t.file}`, kind: t.kind, role: t.role, offset: Number.isNaN(st) ? 0 : (st - t0) / 1000 };
  });
  return { tracks, title: manifest.session.title };
});
