// End to end: on a computer with Google Drive for desktop, the first sign-in offers
// to keep Sittings in the Google Drive folder; one click, and that's where they go.
// (The Google Drive app then copies them to the cloud; that part is Google's.)
//
//   SONDAGE_FEATURES= node server.mjs &
//   node e2e-folder.mjs
import { _electron as electron } from "playwright-core";
import fs from "node:fs";
import path from "node:path";

const SP = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(SP, "out");
const DESK = path.resolve(SP, "../desktop");
const home = path.join(OUT, "folder-home");
const userData = path.join(OUT, "folder-userdata");
for (const p of [home, userData]) fs.rmSync(p, { recursive: true, force: true });
// Where Google Drive for desktop puts "My Drive" (the older layout, also used on Linux).
const myDrive = path.join(home, "Google Drive", "My Drive");
fs.mkdirSync(myDrive, { recursive: true });
fs.mkdirSync(path.join(home, "Desktop"), { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `folder-${name}.png`) });
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const fail = (m) => { throw new Error(m); };

const env = { ...process.env, HOME: home, SONDAGE_USER_DATA: userData, SONDAGE_FAKE_MEDIA: "1", SONDAGE_SERVER_URL: "http://localhost:3999", SONDAGE_TSA_URL: "" };
delete env.SONDAGE_ARCHIVE_DIR;
const app = await electron.launch({ executablePath: path.join(DESK, "node_modules/electron/dist/electron"), args: [DESK, "--no-sandbox"], env });
const win = await app.firstWindow();
win.on("pageerror", (e) => console.log("PAGEERROR", e.message));
win.on("dialog", (d) => d.accept());
await win.setViewportSize({ width: 1280, height: 860 }).catch(() => {});
await win.waitForSelector("#view-signin:not([hidden])");
await win.click("#signin-helpers summary");
await win.fill('#signin-form [name="email"]', "eleanor@sondage.test");
await win.fill('#signin-form [name="password"]', "sondage-demo-2026");
await win.click('#signin-form button[type="submit"]');

await win.waitForSelector("#view-storage:not([hidden])", { timeout: 20000 });
const offer = (await win.textContent("#storage-folders")).trim();
step(`storage setup offers: "${offer}"`);
if (offer !== "Keep them in my Google Drive") fail("expected one button for Google Drive");
await shot(win, "1-setup");
await win.click("#storage-folders [data-use-folder]");

await win.waitForSelector("#view-home:not([hidden]) [data-join]", { timeout: 20000 });
const cfg = JSON.parse(fs.readFileSync(path.join(userData, "config.json"), "utf8"));
step(`Sittings will be filed in: ${path.relative(OUT, cfg.archiveDir)}`);
if (cfg.archiveDir !== path.join(myDrive, "vault")) fail("Sittings should go in My Drive/vault");
if (!fs.existsSync(cfg.archiveDir)) fail("the vault folder should exist");

await win.click('#nav [data-go="settings"]');
await win.waitForSelector("#view-settings:not([hidden]) #storage-help-list li");
const where = (await win.textContent("#storage-help-list")).replace(/\s+/g, " ").trim();
step(`Help says: ${where}`);
if (!/Your Google Drive/.test(where)) fail("Help should say Sittings are in Google Drive");
await shot(win, "2-help");
await app.close();
step("done");
