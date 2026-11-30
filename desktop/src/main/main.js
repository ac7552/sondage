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
import { sittingNames, recordingLabel, groupSides, writeMaster, sittingRecord, fileSitting, fileConfirmation } from "../core/sitting.js";
import { audioReport } from "../core/report.js";
import { mirrorObject } from "../core/mirror.js";
import { detectSyncFolders, syncedBy as syncedFolder } from "../core/syncfolders.js";
import { buildOrderPackage, pressMix } from "../core/producer.js";
import { premisXml, aboutText } from "../core/premis.js";
import { locate, verifyObject, listObjects } from "../core/ocfl.js";
import { Dropbox, startAuthorization, exchangeCode, REDIRECT_PORT, sittingsThatFit, VIDEO_MBPS } from "../core/dropbox.js";
import http from "node:http";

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
    title: "Sondage",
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
  if (!["fellow", "heir"].includes(data.user.role)) throw new Error("The desktop app is for the Fellow. Historians and admins use the web app.");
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

// ---------------------------------------------------------------- a recording, first version
//
// When a recording ends (the Speaker's cassette is full, or they paused too long): for
// each side, build the archival file (raw, one voice per channel) and the record-ready
// file (both voices centred, 44.1 kHz 24-bit); file them as a new version of the
// Speaker's archive with the recording's record and its preservation record. Then copy
// the archive to every other destination, send the audio report for the LSP, and queue
// the confirmation email. Each step is reported to the window as it happens.

const deliverProgress = (msg) => BrowserWindow.getAllWindows()[0]?.webContents.send("deliver:progress", msg);

// sides: [{ side, startedAt, endedAt }] from the room, for the times in the record.
handle("rec:deliver", async ({ sessionId, seasonKey, type = "voice_capsule", number = 1, episode = null, sitting, startedAt, endedAt, interviewId, sides: times = [], sideMinutes, people = {}, endedReason = "completed", solo = false }) => {
  const s = await rec(String(sessionId));
  const label = recordingLabel({ type, number: number || sitting || 1, episode });
  const names = sittingNames({ seasonKey, label, date: startedAt });
  const groups = groupSides(s.state.tracks).filter((g) => g.fellowAudio.length);
  if (!groups.length) throw new Error("Nothing was recorded on this computer.");
  deliverProgress({ step: "arrived", sides: groups.length, scholar: groups.some((g) => g.scholarAudio.length) });
  const chunkFile = (t, c) => s.chunkPath(t.id, c.index);
  const files = [];
  const sides = [];
  for (const g of groups) {
    const L = String.fromCharCode(64 + g.side);
    deliverProgress({ step: "saving", side: L });
    const archivalName = names.archival(g.side);
    const archivalTmp = path.join(s.dir, path.basename(archivalName));
    const master = await writeMaster({ fellowTracks: g.fellowAudio, scholarTracks: solo ? [] : g.scholarAudio, chunkFile, outFile: archivalTmp, mono: solo });
    files.push({ src: archivalTmp, name: archivalName, sha512: master.sha512, bytes: (await fsp.stat(archivalTmp)).size, side: g.side, kind: "archival", what: solo ? `Side ${L}, archival: the Speaker alone, exactly as recorded` : `Side ${L}, archival: channel 1 (left) the Speaker, channel 2 (right) the Scholar, exactly as recorded` });
    const readyName = names.recordReady(g.side);
    const readyTmp = path.join(s.dir, readyName);
    const ready = await pressMix(archivalTmp, readyTmp);
    files.push({ src: readyTmp, name: readyName, sha512: ready.sha512, bytes: ready.bytes, side: g.side, kind: "record-ready", what: `Side ${L}, record-ready: both voices centred, ${ready.sampleRate} Hz 24-bit, loudest moment at -1 dBFS` });
    const when = times.find((x) => Number(x.side) === g.side) || {};
    sides.push({ side: g.side, startedAt: when.startedAt, endedAt: when.endedAt, archivalName, master, readyName, ready, tracks: [...g.fellowAudio, ...(solo ? [] : g.scholarAudio)] });
  }
  const record = sittingRecord({ seasonKey, label, type, episode, number: type === "season_episode" ? null : number, startedAt, endedAt, sides, sideMinutes, endedReason, solo });
  const root = store.config().archiveDir;
  // Filed as a new version of the Speaker's archive (OCFL), with its preservation
  // record (PREMIS) and, the first time, the guide to reading the archive.
  const filedAt = new Date().toISOString();
  deliverProgress({ step: "filing" });
  const placed = await fileSitting({
    root, names, files, record, stageDir: s.dir, about: aboutText({ seasonKey }),
    premisFor: ({ version }) => premisXml({
      sitting: { seasonKey, sitting: label, startedAt, endedAt, sides: times },
      files: [...files.map((f) => ({ ...f, logical: `${names.logical}/${f.name}` })), { logical: `${names.logical}/${names.record}`, name: names.record, what: "The recording's record" }],
      people, tracks: Object.values(s.state.tracks), filedAt, version,
      software: { app: "Sondage desktop app", version: app.getVersion(), electron: process.versions.electron, os: `${process.platform} ${process.arch}` },
    }),
  });
  // The evidence a Licensed Sound Professional reviews.
  deliverProgress({ step: "report" });
  const report = await audioReport({ label, solo, sides: sides.map((x) => ({ side: `Side ${String.fromCharCode(64 + x.side)}`, file: placed.files[x.archivalName], tracks: x.tracks })) });
  // The filed copies are verified, so the staged pieces can go.
  await fsp.rm(s.dir, { recursive: true, force: true });
  sessions.delete(String(sessionId));

  // A copy at every other destination the Speaker set up.
  const copies = await mirrorAll(root, names);
  queue([
    ...(store.readSecret("dropbox") ? await archiveUploads(root, names) : []),
    ...(interviewId ? [{ kind: "report", interviewId, report, label: "report" }] : []),
    ...(interviewId ? [{ kind: "email", interviewId, started_at: new Date(startedAt).toISOString(), ended_at: new Date(endedAt).toISOString(), ended_reason: endedReason }] : []),
  ]);
  const durationSeconds = record.duration_seconds;
  store.writeConfig({ lastSitting: { dir: placed.dir, label, master: placed.files[sides[0].readyName], record: placed.record, durationSeconds, sides: sides.length, endedReason, at: new Date().toISOString() } });
  return {
    dir: placed.dir, record: placed.record, files: Object.keys(placed.files), durationSeconds, version: placed.version, label, report: { verdict: report.verdict },
    sides: sides.map((x) => ({ side: x.side, archival: x.archivalName, recordReady: x.readyName, sha512: x.master.sha512, durationSeconds: x.master.durationSeconds })),
    sync: syncedBy(root), copies,
  };
});

// ---------------------------------------------------------------- more than one copy
//
// Our recommendation: at least three places hold the archive (this computer's folder,
// plus at least two more: a cloud-synced folder, an external drive, Dropbox). The first
// is where it's filed; the rest are exact copies, made right after each recording. A
// destination that isn't reachable (a drive unplugged) is retried at the next recording
// and shows on the Recording destination page.
async function mirrorAll(root, names) {
  const out = [];
  for (const dest of store.config().mirrors || []) {
    deliverProgress({ step: "copy", to: dest.label || dest.path });
    try {
      const r = await mirrorObject({ from: path.join(root, names.storage), to: path.join(dest.path, names.storage), id: names.object });
      out.push({ ...dest, ok: true, copied: r.copied, at: new Date().toISOString() });
    } catch (err) {
      out.push({ ...dest, ok: false, error: String(err.message || err), at: new Date().toISOString() });
    }
  }
  store.writeConfig({ mirrorStatus: Object.fromEntries(out.map((d) => [d.path, { ok: d.ok, at: d.at, error: d.error || null }])) });
  return out;
}

// The LSP has confirmed a recording (or asked for attention): their confirmation is filed
// in the archive as a new version beside the recording, never changing what's there.
handle("lsp:file", async ({ seasonKey, type, number, episode, startedAt, confirmation }) => {
  const label = recordingLabel({ type, number, episode });
  const names = sittingNames({ seasonKey, label, date: startedAt });
  const root = store.config().archiveDir;
  const r = await fileConfirmation({ root, names, confirmation, stageDir: app.getPath("temp") });
  await mirrorAll(root, names);
  if (store.readSecret("dropbox")) queue(await archiveUploads(root, names));
  return r;
});

// The cloud copy of the archive mirrors it: the new version's files first, then the
// archive's own files, the inventory last (so the cloud's list never names a file that
// isn't there yet). Paths in Dropbox match the ones on this computer, under /vault.
async function archiveUploads(root, names) {
  const objectDir = path.join(root, names.storage, names.object);
  const inv = JSON.parse(await fsp.readFile(path.join(objectDir, "inventory.json"), "utf8"));
  const remote = (local) => "/vault/" + path.relative(root, local).split(path.sep).join("/");
  const walk = async (dir) => (await fsp.readdir(dir, { withFileTypes: true })).flatMap((e) => (e.isDirectory() ? [] : [path.join(dir, e.name)]))
    .concat(...(await Promise.all((await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => walk(path.join(dir, e.name))))));
  const versionFiles = (await walk(path.join(objectDir, inv.head))).filter((f) => !/inventory\.json/.test(path.basename(f)));
  const label = (f) => (f.endsWith(".wav") ? "recording" : f.endsWith(".webm") ? "video" : "archive");
  return [
    ...versionFiles.map((local) => ({ kind: "upload", local, remote: remote(local), label: label(local) })),
    ...["0=ocfl_1.1", "ocfl_layout.json"].map((n) => path.join(root, names.storage, n)).map((local) => ({ kind: "upload", local, remote: remote(local), label: "archive" })),
    ...[path.join(objectDir, "0=ocfl_object_1.1"), path.join(objectDir, inv.head, "inventory.json"), path.join(objectDir, inv.head, "inventory.json.sha512")].map((local) => ({ kind: "upload", local, remote: remote(local), label: "archive" })),
    ...[path.join(objectDir, "inventory.json"), path.join(objectDir, "inventory.json.sha512")].map((local) => ({ kind: "upload", local, remote: remote(local), label: "archive", overwrite: true })),
  ];
}

// ---------------------------------------------------------------- the archive, checked over time
//
// OAIS asks that an archive keep checking what it holds. Every day (and at start), the app
// recomputes the SHA-512 of every file in the Senior Fellow's archive and compares it
// with the inventory. The result shows in Help; a problem shows on the home screen.
let checking = null;
async function checkArchive() {
  if (checking) return checking;
  checking = (async () => {
    const storage = path.join(store.config().archiveDir, "sondage-archive");
    const objects = await listObjects(storage);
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

const syncFolders = () => detectSyncFolders({ home: app.getPath("home") });
function syncedBy(dir) {
  const f = syncedFolder(dir, syncFolders());
  return f ? { kind: f.kind, label: f.label, path: f.path } : null;
}
handle("folder:status", () => {
  const { archiveDir, mirrors = [], mirrorStatus = {} } = store.config();
  return {
    archiveDir, synced: syncedBy(archiveDir), options: syncFolders(), chosen: !!store.config().folderChosen,
    mirrors: mirrors.map((m) => ({ ...m, reachable: fs.existsSync(m.path), synced: syncedBy(m.path), last: mirrorStatus[m.path] || null })),
    dropbox: !!store.readSecret("dropbox"),
  };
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

// ---------------------------------------------------------------- the Senior Fellow's Dropbox

const dropboxAppKey = () => store.config().dropboxAppKey || null;
function dropbox() {
  const saved = store.readSecret("dropbox");
  if (!saved || !dropboxAppKey()) return null;
  return new Dropbox({ appKey: dropboxAppKey(), refreshToken: saved.refreshToken });
}

handle("storage:status", () => {
  const saved = store.readSecret("dropbox");
  return { provider: "dropbox", available: !!dropboxAppKey(), connected: !!saved, email: saved?.email || null, name: saved?.name || null, pending: (store.config().outbox || []).length };
});
// How much room is left in the Senior Fellow's Dropbox, and how many Sittings that is.
handle("storage:space", async ({ minutes = 44, video = false } = {}) => {
  const client = dropbox();
  if (!client) return null;
  const s = await client.space();
  return { ...s, sittings: sittingsThatFit(s.free, minutes, video ? VIDEO_MBPS : 0) };
});
// The app key isn't secret; the server says which Dropbox app to use.
handle("storage:setAppKey", ({ appKey }) => store.writeConfig({ dropboxAppKey: appKey || null }));

// Opens Dropbox's own sign-in in the browser; Dropbox sends the person back to a
// one-time address on this computer. The token is kept in the keychain, nowhere else.
let connecting = null;
handle("storage:connect", async () => {
  const appKey = dropboxAppKey();
  if (!appKey) throw new Error("Sondage hasn't set up its Dropbox app yet.");
  if (connecting) connecting.close();
  const { url, verifier, state } = startAuthorization(appKey);
  const code = await new Promise((resolve, reject) => {
    const server = (connecting = http.createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname !== "/dropbox") { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get("state") === state && u.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><meta charset="utf-8"><title>Sondage</title><body style="font:22px/1.5 Georgia,serif;max-width:32em;margin:15vh auto;padding:0 20px;color:#303030"><h1 style="font-weight:400">${ok ? "Dropbox is connected." : "That didn't work."}</h1><p>${ok ? "You can close this window and go back to Sondage." : "Please go back to Sondage and try again."}</p></body>`);
      server.close();
      connecting = null;
      ok ? resolve(ok) : reject(new Error(u.searchParams.get("error_description") || "Dropbox didn't connect."));
    }));
    server.on("error", (err) => reject(new Error(err.code === "EADDRINUSE" ? "Another program is using the address Dropbox returns to. Restart the computer and try again." : err.message)));
    server.listen(REDIRECT_PORT, "127.0.0.1", () => shell.openExternal(url));
    setTimeout(() => { if (server.listening) { server.close(); reject(new Error("Dropbox didn't finish connecting in time. Please try again.")); } }, 10 * 60 * 1000);
  });
  const token = await exchangeCode({ appKey, code, verifier });
  const client = new Dropbox({ appKey, refreshToken: token.refresh_token });
  const account = await client.account();
  store.writeSecret("dropbox", { refreshToken: token.refresh_token, accountId: account.account_id, email: account.email, name: account.name?.display_name || null, connectedAt: new Date().toISOString() });
  return { email: account.email, name: account.name?.display_name || null };
});
// Cancels the sign-in at Dropbox too (best effort), then forgets it here. Sittings
// already in Dropbox stay there; they're the Senior Fellow's.
handle("storage:disconnect", async () => {
  await dropbox()?.revoke().catch(() => {});
  store.deleteSecret("dropbox");
  return true;
});

// ---------------------------------------------------------------- Press Further: a vendor's folder
//
// The CLS placed the order on the website; the app does this by itself, with no button
// for the Speaker. It copies the recording's record-ready files (see core/producer.js)
// into a folder beside the archive, puts it in their Dropbox, and shares that one
// folder with a link that only the vendor is sent. The archival files and everything
// else stay private. Once the vendor has the files, the link is removed.

const orderProgress = (msg) => BrowserWindow.getAllWindows()[0]?.webContents.send("order:progress", msg);

handle("order:send", async ({ order, seasonKey }) => {
  const label = order.label || recordingLabel({ type: order.type || "voice_capsule", number: order.number || order.sitting || 1, episode: order.episode });
  const names = sittingNames({ seasonKey, label, date: new Date() });
  const root = store.config().archiveDir;
  const found = await locate(path.join(root, names.storage), names.object, names.logical);
  if (!found) throw new Error(`The recording ${label} isn't on this computer. Please call Sondage.`);
  // The copy for the producer goes beside the archive, never inside it: a version is
  // never changed once written.
  const sittingDir = found.dir;
  const workDir = path.join(root, "for-producers");
  orderProgress({ step: "make" });
  const sittingFiles = Object.fromEntries(found.files.map((f) => [f.name, f.path]));
  const pkg = await buildOrderPackage({ sittingDir, sittingFiles, outRoot: workDir, order, onProgress: (p) => orderProgress({ step: "make", ...p }) });
  const files = pkg.files.map(({ name, sha512, bytes, what }) => ({ name, sha512, bytes, what }));
  const client = dropbox();
  // Without a Dropbox connection, the folder is ready here for a helper to share.
  if (!client) return { url: null, dir: pkg.dir, folder: pkg.folderName, files };

  const remote = `/vault/for-producers/${pkg.folderName}`;
  const total = pkg.files.reduce((n, f) => n + f.bytes, 0);
  const space = await client.space().catch(() => null);
  if (space && space.free < total) {
    const full = new Error("Your Dropbox doesn't have room for the copy. Please ask your family or Sondage to add space.");
    full.full = true;
    throw full;
  }
  let sent = 0;
  for (const f of pkg.files) {
    orderProgress({ step: "upload", name: f.name, done: sent, total });
    await client.upload(f.local, `${remote}/${f.name}`, { onProgress: (done) => orderProgress({ step: "upload", name: f.name, done: sent + done, total }) });
    sent += f.bytes;
  }
  orderProgress({ step: "share" });
  const url = await client.share(remote);
  store.writeConfig({ orderLinks: { ...(store.config().orderLinks || {}), [order.id]: url } });
  return { url, dir: pkg.dir, folder: pkg.folderName, remote, files };
});

// The producer has the files: the link stops working.
handle("order:unshare", async ({ orderId, url }) => {
  const link = url || store.config().orderLinks?.[orderId];
  if (link) {
    const client = dropbox();
    if (!client) throw new Error("Dropbox isn't connected, so the link can't be removed from here.");
    await client.unshare(link);
  }
  const links = { ...(store.config().orderLinks || {}) };
  delete links[orderId];
  store.writeConfig({ orderLinks: links });
  return true;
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
        if (item.kind === "upload") {
          const client = dropbox();
          if (!client) throw new Error("Dropbox isn't connected.");
          if (!fs.existsSync(item.local)) throw new Error(`${path.basename(item.local)} is no longer on this computer.`);
          // Check there's room first; if not, keep it here and say so plainly.
          const size = fs.statSync(item.local).size;
          const space = await client.space().catch(() => null);
          if (space && space.free < size) {
            const full = new Error("Your Dropbox is full.");
            full.full = true;
            throw full;
          }
          await client.upload(item.local, item.remote, { overwrite: !!item.overwrite, onProgress: (done, total) => notify({ id: item.id, label: item.label, done, total }) });
        } else if (item.kind === "email") {
          await api("POST", `/api/v1/interviews/${item.interviewId}/sitting`, { started_at: item.started_at, ended_at: item.ended_at, ended_reason: item.ended_reason });
        } else if (item.kind === "report") {
          await api("POST", `/api/v1/interviews/${item.interviewId}/report`, { report: item.report });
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
