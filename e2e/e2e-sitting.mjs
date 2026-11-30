// End to end, the first version (Sondage Resounder), as it would happen:
//   The Speaker signs in with the setup code from their Legacy Scholar. Their Recording
//   destination has three places and their Family Liaison, so Join is on. The Scholar
//   joins from the browser. Nothing records until the Speaker presses Record. Part-way
//   through Side A they press Pause, then Record again; Side A stops by itself. After a
//   break, the Speaker presses Record for Side B; it stops by itself, and the recording
//   is filed away: each side's archival file (raw, one voice per channel) and
//   record-ready file (both voices centred, 44.1 kHz), the record and the preservation
//   record, as a new version of the Speaker's archive, copied to every other place. The
//   audio report goes to Sondage for the Licensed Sound Professional; their confirmation
//   comes back and is filed beside the recording. Then the Speaker records a private
//   addendum on their own, pauses, and doesn't come back: the cassette is filed unfinished.
//
// Run the stand-in server with every extra feature off, short sides and a short pause limit:
//   SONDAGE_FEATURES= SIDE_MINUTES=0.25 PAUSE_LIMIT=15 node server.mjs &
//   node e2e-sitting.mjs
import { _electron as electron, chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const SP = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(SP, "out");
const DESK = path.resolve(SP, "../desktop");
const archive = path.join(OUT, "sitting-desktop", "vault");
// Two more places on the Recording destination: a second synced folder and an external drive.
const mirrors = [path.join(OUT, "sitting-desktop", "Google Drive", "vault"), path.join(OUT, "sitting-desktop", "Backup Drive", "vault")];
const userData = path.join(OUT, "sitting-userdata");
for (const p of [path.join(OUT, "sitting-desktop"), userData]) fs.rmSync(p, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const m of mirrors) fs.mkdirSync(m, { recursive: true });
// CLOUD=1: this computer is connected to a stand-in Dropbox (served by server.mjs), and
// the archive's cloud copy is checked too.
const CLOUD = !!process.env.CLOUD;
if (CLOUD) {
  fs.rmSync(path.join(OUT, "dropbox"), { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "dropbox.plain"), JSON.stringify({ refreshToken: "standin-refresh", accountId: "dbid:standin", email: "eleanor@example.com", name: "Eleanor Ruiz" }));
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `sitting-${name}.png`) });
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const fail = (m) => { throw new Error(m); };
const server = (p, opts) => fetch(`http://localhost:3999${p}`, opts).then((r) => r.json());
const sha512 = (f) => crypto.createHash("sha512").update(fs.readFileSync(f)).digest("hex");

// ---------------------------------------------------------------- the Speaker signs in with their code
const app = await electron.launch({
  executablePath: path.join(DESK, "node_modules/electron/dist/electron"),
  args: [DESK, "--no-sandbox"],
  env: { ...process.env, SONDAGE_USER_DATA: userData, SONDAGE_FAKE_MEDIA: "1", SONDAGE_SERVER_URL: "http://localhost:3999", SONDAGE_ARCHIVE_DIR: archive, SONDAGE_MIRRORS: mirrors.join(":"), SONDAGE_TSA_URL: "", ...(CLOUD ? { SONDAGE_DROPBOX_URL: "http://localhost:3999/dbx" } : {}) },
});
const win = await app.firstWindow();
win.on("pageerror", (e) => console.log("SPEAKER PAGEERROR", e.message));
win.on("console", (m) => !/favicon/.test(m.text()) && (m.type() === "error" || process.env.VERBOSE) && console.log("SPEAKER", m.type(), m.text()));
win.on("dialog", (d) => d.accept());
await win.setViewportSize({ width: 1280, height: 860 }).catch(() => {});
await win.waitForSelector("#view-signin:not([hidden])");
await win.fill('#pair-form [name="code"]', "abcd-2344");
await win.click('#pair-form button[type="submit"]');
await win.waitForSelector("#pair-error:not([hidden])");
step(`a wrong code: "${await win.textContent("#pair-error")}"`);
await win.fill('#pair-form [name="code"]', "abcd-2345");
await shot(win, "1-signin");
await win.click('#pair-form button[type="submit"]');
// With a Dropbox app configured, a new computer first asks where recordings are kept.
await win.waitForSelector("#view-storage:not([hidden]), #view-home:not([hidden]) [data-join]", { timeout: 20000 });
if (await win.isVisible("#view-storage")) {
  step("storage setup: " + (await win.textContent("#storage-list")).replace(/\s+/g, " ").trim());
  await win.click("#storage-skip");
}
await win.waitForSelector("#view-home:not([hidden]) [data-join]", { timeout: 20000 });
step("home: " + (await win.textContent("#home-card")).replace(/\s+/g, " ").trim());
const navShown = await win.$$eval("#nav [data-go]", (els) => els.filter((e) => !e.hidden).map((e) => e.textContent.trim()));
step("nav shows: " + navShown.join(", "));
if (navShown.join(",") !== "Home,Recording destination,Press Further,Help") fail("the nav should be Home, Recording destination, Press Further, Help");
if ((await win.textContent("#home-card [data-join]")).trim() !== "Join" || (await win.isDisabled("#home-card [data-join]"))) fail("the home screen should offer Join, switched on");
if (!/Season episode · Formation/.test(await win.textContent("#home-card"))) fail("the home screen should name the recording");
await shot(win, "2-home");
await win.click('#nav [data-go="destinations"]');
await win.waitForSelector("#view-destinations:not([hidden]) #dest-list li");
step("Recording destination: " + (await win.$$eval("#dest-list li", (lis) => lis.map((l) => `${l.className === "done" ? "✓" : "…"} ${l.textContent.replace(/\s+/g, " ").trim()}`).join(" | "))));
if ((await win.$$("#dest-list li.done")).length !== (CLOUD ? 5 : 4)) fail("three places and the Family Liaison should all be ticked");
await shot(win, "2b-destinations");
await win.click('#nav [data-go="further"]');
await win.waitForSelector("#view-further:not([hidden]) .partner");
step("Press Further: " + (await win.$$eval("#further-list h3", (hs) => hs.map((h) => h.textContent).join(", "))));
if (await win.$("#view-further button.primary")) fail("Press Further is information only");
await shot(win, "2c-further");
await win.click('#nav [data-go="home"]');
await win.waitForSelector("#view-home:not([hidden]) [data-join]");

// ---------------------------------------------------------------- the Scholar opens the room
const chrome = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
const hctx = await chrome.newContext({ viewport: { width: 1360, height: 860 }, permissions: ["microphone", "camera"] });
const hist = await hctx.newPage();
hist.on("pageerror", (e) => console.log("SCHOLAR PAGEERROR", e.message));
hist.on("dialog", (d) => d.accept());
await hist.goto("http://localhost:3999/room");
await hist.waitForFunction(() => document.getElementById("key-status").textContent.startsWith("Your signing key"), null, { timeout: 15000 });
if (await hist.$("#room-checklist")) fail("the room checklist should be switched off");
await hist.check("#headphones");
await hist.waitForFunction(() => !document.getElementById("join").disabled, null, { timeout: 10000 });
await hist.click("#join");
step("Scholar is in the room");

// ---------------------------------------------------------------- Join: nothing records until Record
const deckState = () => win.$eval("#deck", (d) => d.dataset.state);
const counter = () => win.$eval("#deck-counter", (d) => d.dataset.text);
await win.click("#home-card [data-join]");
await win.waitForSelector("#view-room:not([hidden])", { state: "attached" });
await win.waitForFunction(() => !document.getElementById("key-rec").disabled, null, { timeout: 30000 });
await win.waitForTimeout(2000);
if ((await deckState()) !== "idle") fail(`nothing should record before the Speaker presses Record (deck: ${await deckState()})`);
if (await win.isVisible("#end-rec")) fail("there is no Stop");
await hist.waitForFunction(() => /press Record/.test(document.getElementById("rec-state").textContent), null, { timeout: 15000 });
step(`connected. Speaker: "${await win.textContent("#room-status")}"; Scholar's page: "${await hist.textContent("#rec-state")}"`);
if (!(await hist.isHidden("#h-start")) || !(await hist.isHidden("#h-end"))) fail("the Scholar's page has no Start or Stop");
await shot(win, "3a-ready");

await win.click("#key-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 15000 });
await hist.waitForFunction(() => /Recording · Side A/.test(document.getElementById("rec-state").textContent), null, { timeout: 15000 });
step(`the Speaker pressed Record: Side A, counter ${await counter()}`);
if (!/^00:1[0-5]$/.test(await counter())) fail(`expected a fifteen-second side, saw ${await counter()}`);
if (await win.isVisible("#leave-room")) fail("no Leave while recording");
await win.waitForTimeout(4000);
await shot(win, "3-side-a");
await shot(hist, "3-scholar");

// ---------------------------------------------------------------- Pause, and Record again
await win.click("#pause-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "paused", null, { timeout: 10000 });
await hist.waitForFunction(() => /Paused by Eleanor/.test(document.getElementById("rec-state").textContent), null, { timeout: 10000 });
const pausedAt = await counter();
step(`paused at ${pausedAt}. Speaker: "${await win.textContent("#pause-left")}"; Scholar: "${await hist.textContent("#rec-state")}"`);
await shot(win, "3b-paused");
await win.waitForTimeout(3000);
if ((await counter()) !== pausedAt) fail("the counter should hold still while paused");
await win.click("#key-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 10000 });
step(`Record again: Side A carries on from ${await counter()}`);

// ---------------------------------------------------------------- Side A stops by itself; a break
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "break", null, { timeout: 40000 });
step(`end of Side A: "${await win.textContent("#room-status")}"`);
if ((await win.textContent("#start-rec")).trim() !== "Record Side B") fail("the Speaker should be offered Record Side B");
await shot(win, "4-break");
await win.waitForTimeout(3000); // the break: nothing is recorded

await win.click("#start-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 20000 });
await win.waitForTimeout(800);
if ((await win.textContent("#cassette-side")) !== "B") fail("the cassette should show Side B");
await hist.waitForFunction(() => /Side B/.test(document.getElementById("rec-state").textContent), null, { timeout: 15000 });
step(`Side B recording; counter ${await counter()}`);
await win.waitForTimeout(3000);
await shot(win, "5-side-b");

// ---------------------------------------------------------------- Side B stops by itself, and it's filed away
await win.waitForFunction(() => !document.getElementById("archive-scroll").hidden || /Filed away|We need a little help/.test(document.getElementById("seal-title").textContent), null, { timeout: 60000 });
await shot(win, "5b-filing");
await win.waitForFunction(() => /Filed away|We need a little help/.test(document.getElementById("seal-title").textContent), null, { timeout: 120000 });
const err = await win.$eval("#seal-error", (e) => (e.hidden ? null : e.textContent));
await shot(win, "6-filed");
if (err) fail("filing failed: " + err);
step("filed: " + (await win.textContent("#seal-title")) + " " + (await win.textContent("#seal-lede")));
step("steps: " + (await win.$$eval("#seal-steps li", (lis) => lis.map((l) => `${l.dataset.label} [${l.className}] ${l.querySelector(".say").textContent}`).join(" | "))));
if ((await win.$$("#seal-steps li.done")).length !== 5) fail("every File Away step should be done");

// ---------------------------------------------------------------- the files
const objectDir = path.join(archive, "sondage-archive/2027-ruiz-eleanor");
const dir = path.join(objectDir, "v1/content/03-sittings/formation");
const today = new Date();
const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
const base = `2027-ruiz-eleanor_formation`;
const list = (d) => fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort();
const files = list(dir);
step("filed: " + path.relative(path.join(OUT, "sitting-desktop"), dir) + "/\n    " + files.map((f) => `${f} (${(fs.statSync(path.join(dir, f)).size / 1e6).toFixed(1)} MB)`).join("\n    "));
const expected = [
  `raw/${base}_archival-side-a_${day}.wav`, `raw/${base}_archival-side-b_${day}.wav`,
  `${base}_record-ready-side-a_${day}.wav`, `${base}_record-ready-side-b_${day}.wav`,
  `${base}_sitting-record_${day}.json`, `${base}_premis_${day}.xml`,
];
for (const f of expected) if (!files.includes(f)) fail(`missing ${f}`);
if (files.some((f) => /\.webm$/.test(f))) fail("no video in the first version");
if (files.some((f) => !/^[a-z0-9_./-]+$/.test(f))) fail("names must be lowercase, hyphens and underscores");

const record = JSON.parse(fs.readFileSync(path.join(dir, `${base}_sitting-record_${day}.json`), "utf8"));
if (record.type !== "Season episode" || record.recording !== "formation" || record.ended.reason !== "completed") fail("the record should say what this is and that it was completed");
for (const [i, side] of record.sides.entries()) {
  const wav = fs.readFileSync(path.join(dir, side.archival.file));
  if (sha512(path.join(dir, side.archival.file)) !== side.archival.sha512) fail(`${side.side}: the record's SHA-512 doesn't match the archival file`);
  const fmt = wav.readUInt16LE(20), channels = wav.readUInt16LE(22), rate = wav.readUInt32LE(24), bits = wav.readUInt16LE(34);
  const dataBytes = wav.readUInt32LE(54);
  const samples = new Float32Array(wav.buffer.slice(wav.byteOffset + 58, wav.byteOffset + 58 + dataBytes));
  const rms = (ch) => { let s = 0, n = 0; for (let k = ch; k < samples.length; k += 2) { s += samples[k] * samples[k]; n++; } return Math.sqrt(s / n); };
  const seconds = samples.length / 2 / rate;
  step(`${side.side} archival: ${fmt === 3 ? "float" : fmt}, ${bits}-bit, ${channels} channels, ${rate} Hz, ${seconds.toFixed(1)}s; left (Speaker) RMS ${rms(0).toFixed(4)}, right (Scholar) RMS ${rms(1).toFixed(4)}`);
  if (fmt !== 3 || bits !== 32 || channels !== 2) fail("the archival file should be 32-bit float, two channels");
  if (!(rms(0) > 0.001 && rms(1) > 0.001)) fail(`both voices should be on ${side.side}`);
  if (seconds < 13 || seconds > 17) fail(`${side.side} should be about fifteen seconds (pauses not recorded), was ${seconds}`);
  if (side.side !== `Side ${"AB"[i]}`) fail("sides out of order");
  const ready = fs.readFileSync(path.join(dir, side.record_ready.file));
  if (sha512(path.join(dir, side.record_ready.file)) !== side.record_ready.sha512) fail("the record-ready SHA-512 doesn't match");
  const rr = { fmt: ready.readUInt16LE(20), ch: ready.readUInt16LE(22), rate: ready.readUInt32LE(24), bits: ready.readUInt16LE(34), secs: ready.readUInt32LE(40) / 6 / ready.readUInt32LE(24) };
  step(`${side.side} record-ready: PCM ${rr.bits}-bit, ${rr.ch} channels, ${rr.rate} Hz, ${rr.secs.toFixed(2)}s, raised ${side.record_ready.gain_db} dB`);
  if (rr.fmt !== 1 || rr.bits !== 24 || rr.ch !== 2 || rr.rate !== 44100) fail("the record-ready file should be 24-bit stereo at 44.1 kHz");
  if (Math.abs(rr.secs - seconds) > 0.01) fail("the record-ready file should be as long as the side");
}
// OAIS: the archive is an OCFL object; every file checks out.
const inv = JSON.parse(fs.readFileSync(path.join(objectDir, "inventory.json"), "utf8"));
if (fs.readFileSync(path.join(archive, "sondage-archive/0=ocfl_1.1"), "utf8") !== "ocfl_1.1\n") fail("the archive should be an OCFL storage root");
if (inv.head !== "v1" || inv.digestAlgorithm !== "sha512") fail("expected version v1, SHA-512");
let checked = 0;
for (const [digest, paths] of Object.entries(inv.manifest)) for (const p of paths) {
  if (sha512(path.join(objectDir, p)) !== digest) fail(`${p} doesn't match the inventory`);
  checked++;
}
const premis = fs.readFileSync(path.join(dir, `${base}_premis_${day}.xml`), "utf8");
for (const want of ["<premis:eventType>capture</premis:eventType>", "<premis:eventType>ingestion</premis:eventType>", "fmt/142", "Eleanor Ruiz", "Dr. Samuel Reyes", "version v1"]) if (!premis.includes(want)) fail(`the preservation record should mention ${want}`);
step(`archive: OCFL object 2027-ruiz-eleanor, ${inv.head}, ${checked} files, all match the inventory`);
// Every other place on the Recording destination holds the same archive.
for (const m of mirrors) {
  const copy = path.join(m, "sondage-archive/2027-ruiz-eleanor");
  if (!fs.readFileSync(path.join(copy, "inventory.json")).equals(fs.readFileSync(path.join(objectDir, "inventory.json")))) fail(`${m}: the copy's inventory differs`);
  for (const [digest, paths] of Object.entries(inv.manifest)) for (const p of paths) if (sha512(path.join(copy, p)) !== digest) fail(`${m}: ${p} differs`);
  step(`copy in ${path.relative(OUT, m)}: identical, ${checked} files checked`);
}

if (CLOUD) {
  // The cloud copy mirrors the archive exactly, inventory included.
  const cloudObject = path.join(OUT, "dropbox/vault/sondage-archive/2027-ruiz-eleanor");
  for (const [digest, paths] of Object.entries(inv.manifest)) for (const p of paths) {
    const f = path.join(cloudObject, p);
    if (!fs.existsSync(f) || sha512(f) !== digest) fail(`the cloud copy of ${p} is missing or different`);
  }
  for (const f of ["inventory.json", "inventory.json.sha512", "0=ocfl_object_1.1", "v1/inventory.json"]) {
    if (!fs.readFileSync(path.join(cloudObject, f)).equals(fs.readFileSync(path.join(objectDir, f)))) fail(`the cloud's ${f} differs`);
  }
  step(`cloud copy: the whole archive mirrored in Dropbox (${checked} files and the inventory)`);
}

// The pause between sides isn't recorded.
const gap = (new Date(record.sides[1].started_at) - new Date(record.sides[0].ended_at)) / 1000;
if (gap < 2) fail(`expected a pause between the sides, saw ${gap}s`);
step(`pause between sides: ${gap.toFixed(1)}s, not recorded`);

// Nothing left behind but the filed copies.
const staging = path.join(userData, "staging");
const left = fs.existsSync(staging) ? fs.readdirSync(staging) : [];
if (left.length) fail(`staging wasn't cleaned up: ${left}`);

// ---------------------------------------------------------------- the server, and the Scholar's copy
const reported = await server("/test/sittings");
if (reported.sittings.length !== 1) fail(`expected one recording reported for the email, got ${reported.sittings.length}`);
step(`server told (for the confirming email): ${reported.sittings[0].started_at} to ${reported.sittings[0].ended_at}`);
const { reports, meeting: mt } = await server("/test/reports");
if (!mt.recording_started_at) fail("the first Record should have told Sondage (the credit is spent)");
if (reports.length !== 1) fail("the audio report should have gone to Sondage");
const rep = reports[0].report;
step(`audio report for the LSP: ${rep.verdict}; ` + rep.sides.map((s) => `${s.side} ${s.verdict} (${s.checks.map((c) => `${c.check}: ${c.status}`).join(", ")})`).join("; "));

await hist.waitForSelector("#done:not([hidden])", { timeout: 20000 });
step("Scholar's page: " + (await hist.textContent("#done h1")) + " " + (await hist.textContent("#done .lede")));
const leftover = await hist.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const names = [];
  for await (const [name] of root.entries()) names.push(name);
  return names;
});
if (leftover.length) fail(`the Scholar's browser still holds: ${leftover}`);
step("the Scholar's browser holds nothing");
await shot(hist, "7-scholar-done");

await chrome.close();

// ---------------------------------------------------------------- the LSP confirms; the archive keeps their word
await server("/test/lsp", { method: "POST", body: JSON.stringify({ meeting: 1, status: "confirmed" }) });
await win.click("#seal-home");
await win.waitForSelector("#view-home:not([hidden]) .tape-stack");
for (let i = 0; i < 40 && !(await server("/test/reports")).meeting.lsp_filed; i++) await win.waitForTimeout(250);
const inv2 = JSON.parse(fs.readFileSync(path.join(objectDir, "inventory.json"), "utf8"));
const lspFile = Object.values(inv2.versions.v2?.state || {}).flat().find((l) => /_lsp-confirmation_/.test(l));
if (inv2.head !== "v2" || !lspFile) fail("the LSP's confirmation should be filed as v2");
const lsp = JSON.parse(fs.readFileSync(path.join(objectDir, inv2.manifest[Object.entries(inv2.versions.v2.state).find(([, ls]) => ls.includes(lspFile))[0]][0]), "utf8"));
step(`LSP confirmation filed in ${inv2.head}: ${lspFile} (${lsp.status}, ${lsp.lsp.name} ${lsp.lsp.certification_number})`);
for (const m of mirrors) if (JSON.parse(fs.readFileSync(path.join(m, "sondage-archive/2027-ruiz-eleanor/inventory.json"), "utf8")).head !== "v2") fail(`${m} should have v2 too`);
await win.click('#nav [data-go="home"]');
await win.waitForSelector("#view-home:not([hidden]) .tape-stack");
step("home afterwards: " + (await win.textContent("#home-card")).replace(/\s+/g, " ").trim());
await shot(win, "8-home-after");

// ---------------------------------------------------------------- on their own: a private addendum, left paused
await win.click("[data-solo]");
await win.waitForFunction(() => document.body.dataset.view === "room" || document.querySelector("#home-card .problem"), null, { timeout: 20000 });
if (await win.$("#home-card .problem")) fail("recording on your own didn't start: " + (await win.textContent("#home-card .problem")));
await win.waitForFunction(() => !document.getElementById("key-rec").disabled, null, { timeout: 15000 });
step(`on their own: "${await win.$eval("#stage", (s) => s.dataset.solo)}"`);
await win.click("#key-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "recording", null, { timeout: 10000 });
await win.waitForTimeout(4000);
await shot(win, "9-solo");
await win.click("#pause-rec");
await win.waitForFunction(() => document.getElementById("deck").dataset.state === "paused", null, { timeout: 10000 });
step(`paused, and not coming back: "${await win.textContent("#pause-left")}"`);
await win.waitForFunction(() => document.body.dataset.view === "seal" && /Filed away|We need a little help/.test(document.getElementById("seal-title").textContent), null, { timeout: 90000 });
await shot(win, "10-solo-filed");
const err2 = await win.$eval("#seal-error", (e) => (e.hidden ? null : e.textContent));
if (err2) fail("filing the addendum failed: " + err2);
step("filed: " + (await win.textContent("#seal-title")) + " " + (await win.textContent("#seal-lede")));
const inv3 = JSON.parse(fs.readFileSync(path.join(objectDir, "inventory.json"), "utf8"));
const addDir = path.join(objectDir, inv3.head, "content/03-sittings/addendum-01");
const addRecord = JSON.parse(fs.readFileSync(path.join(addDir, list(addDir).find((f) => /sitting-record/.test(f))), "utf8"));
const arch = fs.readFileSync(path.join(addDir, addRecord.sides[0].archival.file));
step(`addendum: ${inv3.head}, ${addRecord.type}, ${addRecord.sides.length} side, ${arch.readUInt16LE(22)} channel, ${addRecord.duration_seconds}s; ended: ${addRecord.ended.what_happened}`);
if (addRecord.type !== "Private addendum" || arch.readUInt16LE(22) !== 1 || !addRecord.ended.unfinished) fail("the addendum should be one channel, filed as an unfinished cassette");
if ((await server("/test/sittings")).sittings.at(-1).ended_reason !== "paused_too_long") fail("Sondage should be told it ended on a pause");

await app.close();
step("done");
