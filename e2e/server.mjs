// Stand-in for the Rails app, for end-to-end testing in this sandbox only.
// Mirrors the Rails API used by the desktop app, the Action Cable protocol used
// for signaling, and serves the real historian page scripts and timeline scripts.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { spawn } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PORT = +process.env.PORT || 3999;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const users = {
  fellow: { id: 3, name: "Eleanor Ruiz", email: "eleanor@sondage.test", role: "fellow", password: "sondage-demo-2026", signing_public_key: null },
  historian: { id: 2, name: "Dr. Samuel Reyes", email: "historian@sondage.test", role: "historian", password: "sondage-demo-2026", signing_public_key: null },
};
const fellow = { id: 1, age_recipient: null };
// Features switched on, like the web app's SONDAGE_FEATURES. "all" (the default here)
// keeps the older tests' journey; e2e-sitting.mjs runs with none, the first version.
const FEATURE_NAMES = ["intake", "ten_by_ten", "stages", "timeline", "journal", "matching", "safety_copies", "heirs", "sealed_capsules", "recordings_vault", "device_check", "room_checklist", "record_video", "producer_orders"];
const features = (process.env.SONDAGE_FEATURES ?? "all") === "all" ? FEATURE_NAMES : process.env.SONDAGE_FEATURES.split(",").filter(Boolean);
// Sides of a Sitting, like a cassette: 22 minutes each, two sides (short for tests).
const sideMinutes = +(process.env.SIDE_MINUTES || 22);
const sides = +(process.env.SIDES || 2);
const sittingMinutes = sideMinutes * sides;
const sittingsReported = [];
// The recording a CLS booked (Resounder: a Season episode named for its frame, or a Voice Capsule).
const meeting = { id: 1, title: "Life history interview with Eleanor Ruiz", media_type: process.env.MEDIA || (features.includes("sealed_capsules") ? "video" : "audio"), status: process.env.MEETING_STATUS || "scheduled", scheduled_at: new Date(Date.now() + 3600e3).toISOString(),
  accession_type: process.env.ACCESSION || "season_episode", episode: process.env.EPISODE || "formation", number: 1, lsp_status: null, lsp_filed: false, recording_started_at: null, recorded_at: null, ended_reason: null };
const addenda = []; // recordings the Speaker made alone
const reports = []; // audio reports, for the LSP
const resounder = {
  pauseLimit: +(process.env.PAUSE_LIMIT || 600),
  destinationsRequired: +(process.env.DESTINATIONS || 3),
  liaison: { name: "Ana Ruiz", relationship: "daughter", shared_at: process.env.LIAISON_SHARED === "0" ? null : new Date(Date.now() - 86400e3).toISOString() },
  addendaAllocated: +(process.env.ADDENDA ?? 2),
  setupCode: "ABCD2345",
};
const findMeeting = (id) => (String(id) === "1" ? meeting : addenda.find((a) => String(a.id) === String(id)));
const tokens = new Map(); // token -> "fellow" | "heir"
users.heir = { id: 9, name: "Ana Ruiz", email: "ana@example.com", role: "heir", password: "heir-demo-2026" };
const claim = { id: 1, status: null, contactSha: null, release_after: null }; // after a Fellow's death
// Sondage's copy is unlocking half || signing half (66 hex each); see web/app/models/safety_share.rb.
const unlockingHalf = (hex) => (/^[0-9a-f]{132}$/i.test(hex || "") ? hex.slice(0, 66) : hex);
const safety = { sondageShare: null, contacts: [], recoveries: [] };
const sha = (hex) => crypto.createHash("sha256").update(Buffer.from(hex, "hex")).digest("hex");
export const state = { receipt: null };

// RELAY=1: run a local TURN relay and make both sides use only the relay, the way
// two homes that can't reach each other directly would. Credentials are made the
// same way the Rails app makes them (coturn's shared-secret scheme).
const RELAY = !!process.env.RELAY;
const iceFor = (userId) => {
  if (!RELAY) return { ice_servers: [], relay_only: false };
  const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${userId}`;
  const credential = crypto.createHmac("sha1", "test-secret").update(username).digest("base64");
  return { ice_servers: [{ urls: ["turn:127.0.0.1:3478?transport=udp"], username, credential }], relay_only: true };
};
if (RELAY) {
  // The real coturn relay, set up the way deploy/coturn/turnserver.conf sets it up.
  const turn = spawn("turnserver", ["-n", "--listening-ip=127.0.0.1", "--relay-ip=127.0.0.1", "--listening-port=3478", "--use-auth-secret", "--static-auth-secret=test-secret",
    "--realm=sondage.test", "--no-tls", "--no-dtls", "--allow-loopback-peers", "--no-cli", "--fingerprint", "--no-multicast-peers", "--log-file=stdout"], { stdio: ["ignore", "pipe", "pipe"] });
  turn.stdout.on("data", (d) => /allocation|error/i.test(d) && fs.appendFileSync(new URL("./out/turn.log", import.meta.url), d));
  process.on("exit", () => turn.kill());
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => process.exit(0));
  log("TURN relay (coturn) on 127.0.0.1:3478, relay only");
}

const sample = JSON.parse(fs.readFileSync(new URL("./sample-timeline.json", import.meta.url)));

// Journal and matching, as the Rails API returns them.
const jr = {
  nextId: 1, entries: [], voices: new Map(),
  prompts: [{ id: 1, text: "What did your mother cook on Sundays in Ponce?", from: "Dr. Samuel Reyes", dismissed: false }, { id: 2, text: "Do you remember the first time you saw snow?", from: "Dr. Samuel Reyes", dismissed: false }],
};
const answered = () => new Set(jr.entries.map((e) => e.prompt?.id).filter(Boolean));
const waitingPrompts = () => jr.prompts.filter((p) => !p.dismissed && !answered().has(p.id)).map(({ id, text, from }) => ({ id, text, from }));
function saveEntry(e, b) {
  const x = b.entry || {};
  if (x.body !== undefined && e.id && e.body && x.body !== e.body) {
    e.versions = e.versions || [];
    e.versions.unshift({ id: Date.now(), body: e.body, written_until: new Date().toISOString() });
  }
  if (x.body !== undefined) e.body = x.body;
  e.versions_count = (e.versions || []).length;
  if (x.shared_with_historian !== undefined) e.shared_with_historian = !!x.shared_with_historian;
  if (x.era_id !== undefined) { const era = sample.eras.find((r) => String(r.id) === String(x.era_id)); e.era = era ? { id: era.id, title: era.title } : null; }
  if (x.journal_prompt_id) { const pr = jr.prompts.find((r) => r.id === +x.journal_prompt_id); e.prompt = pr ? { id: pr.id, text: pr.text } : null; }
  if (b.remove_voice) { jr.voices.delete(e.id); e.voice = null; }
  if (x.voice?.base64) {
    const bytes = Buffer.from(x.voice.base64, "base64");
    const type = String(x.voice.content_type).split(";")[0];
    jr.voices.set(e.id, { bytes, type });
    e.voice = { content_type: type, bytes: bytes.length };
  }
  if (!e.body && !e.voice) return "Write something or record your voice";
  e.updated_at = new Date().toISOString();
  return null;
}
const hist = {
  matched: null, seeking: false, intro: "", languages: "",
  list: [
    { id: 2, name: "Dr. Samuel Reyes", headline: "Oral historian of Puerto Rican New York", bio: "I grew up in East Harlem listening to my grandmother's stories. I speak English and Spanish, and I like to go slowly.", languages: ["English", "Spanish"], regions: ["New York", "Puerto Rico"], specialties: ["Migration", "family businesses", "music"], chosen: false, wants_you: true },
    { id: 4, name: "Grace Whitfield", headline: "Life stories of working people in the American South", bio: "I spent my career at a small-town library in Georgia. I am a patient listener and I never rush.", languages: ["English"], regions: ["Georgia", "the Carolinas"], specialties: ["Farming", "nursing"], chosen: false, wants_you: false },
    { id: 5, name: "Dr. Daniel Okonkwo", headline: "Historian of postwar immigration and city life", bio: "I record the lives of people who built new homes in American cities after the war.", languages: ["English", "French"], regions: ["New York", "Chicago"], specialties: ["Immigration", "faith"], chosen: false, wants_you: false },
  ],
};

function json(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b ? JSON.parse(b) : {})); });
}
const types = { ".js": "text/javascript", ".css": "text/css", ".jpg": "image/jpeg", ".html": "text/html" };
function file(res, p) {
  if (!fs.existsSync(p)) return json(res, 404, { error: "nf" });
  res.writeHead(200, { "Content-Type": types[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
}
// A record or tape on order (ORDER=vinyl|cassette|thumb_drive|bound_transcript), like the web app's ProducerOrder.
const order = process.env.ORDER ? { id: 1042, medium: process.env.ORDER, copies: 2, status: "ordered", share_url: null, files: [], received_at: null, link_removed_at: null } : null;
const orderJson = () => (order && features.includes("producer_orders") ? [{
  id: order.id, format: order.medium, copies: order.copies, accession_type: meeting.accession_type, episode: meeting.episode, number: meeting.number, status: order.status, producer: { name: "Northside Pressing" },
  remove_link: !!order.received_at && !order.link_removed_at, share_url: order.received_at && !order.link_removed_at ? order.share_url : null,
}] : []);

// ---------------------------------------------------------------- a stand-in for Dropbox (SONDAGE_DROPBOX_URL)
// Just enough of Dropbox's API for the desktop app: sign-in refresh, space, uploads
// (with Dropbox's content hash), metadata, and shared links. Files go to out/dropbox.
const DBX = path.join(path.dirname(new URL(import.meta.url).pathname), "out", "dropbox");
const dbx = { links: new Map(), sessions: new Map(), revoked: [] };
function raw(req) {
  return new Promise((r) => { const parts = []; req.on("data", (c) => parts.push(c)); req.on("end", () => r(Buffer.concat(parts))); });
}
function contentHash(buf) {
  const blocks = [];
  for (let i = 0; i < buf.length; i += 4 * 1024 * 1024) blocks.push(crypto.createHash("sha256").update(buf.subarray(i, i + 4 * 1024 * 1024)).digest());
  return crypto.createHash("sha256").update(Buffer.concat(blocks)).digest("hex");
}
const dbxPath = (p) => path.join(DBX, p.replace(/^\/+/, ""));
const meta = (p) => { const b = fs.readFileSync(dbxPath(p)); return { ".tag": "file", name: path.basename(p), path_display: p, size: b.length, content_hash: contentHash(b) }; };
function store(p, buf, res) {
  const f = dbxPath(p);
  if (fs.existsSync(f)) return json(res, 409, { error_summary: "path/conflict/file/..", error: { ".tag": "path", reason: { ".tag": "conflict" } } });
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, buf);
  return json(res, 200, meta(p));
}
async function dropboxStandin(req, res, p) {
  const arg = JSON.parse(req.headers["dropbox-api-arg"] || "null");
  if (p === "/oauth2/token") return json(res, 200, { access_token: "standin-access", expires_in: 14400, token_type: "bearer" });
  if (p === "/2/users/get_space_usage") return json(res, 200, { used: 30e9, allocation: { ".tag": "individual", allocated: 2000e9 } });
  if (p === "/2/users/get_current_account") return json(res, 200, { account_id: "dbid:standin", email: "eleanor@example.com", name: { display_name: "Eleanor Ruiz" } });
  if (p === "/2/files/get_metadata") { const b = await body(req); return fs.existsSync(dbxPath(b.path)) ? json(res, 200, meta(b.path)) : json(res, 409, { error_summary: "path/not_found/" }); }
  if (p === "/2/files/upload") return store(arg.path, await raw(req), res);
  if (p === "/2/files/upload_session/start") { const id = crypto.randomUUID(); dbx.sessions.set(id, [await raw(req)]); return json(res, 200, { session_id: id }); }
  if (p === "/2/files/upload_session/append_v2") { dbx.sessions.get(arg.cursor.session_id).push(await raw(req)); return json(res, 200, null); }
  if (p === "/2/files/upload_session/finish") { const parts = dbx.sessions.get(arg.cursor.session_id); parts.push(await raw(req)); return store(arg.commit.path, Buffer.concat(parts), res); }
  if (p === "/2/sharing/create_shared_link_with_settings") {
    const b = await body(req);
    if (!fs.existsSync(dbxPath(b.path))) return json(res, 409, { error_summary: "path/not_found/" });
    if (dbx.links.has(b.path)) return json(res, 409, { error_summary: "shared_link_already_exists/" });
    const url = `https://www.dropbox.com/scl/fo/${crypto.randomBytes(6).toString("hex")}/${path.basename(b.path)}?dl=0`;
    dbx.links.set(b.path, { url, settings: b.settings });
    log(`dropbox stand-in: shared ${b.path} (${b.settings?.access}, ${b.settings?.audience})`);
    return json(res, 200, { ".tag": "folder", url, path_lower: b.path.toLowerCase() });
  }
  if (p === "/2/sharing/list_shared_links") { const b = await body(req); const l = dbx.links.get(b.path); return json(res, 200, { links: l ? [{ url: l.url }] : [] }); }
  if (p === "/2/sharing/revoke_shared_link") {
    const b = await body(req);
    const entry = [...dbx.links].find(([, l]) => l.url === b.url);
    if (!entry) return json(res, 409, { error_summary: "shared_link_not_found/" });
    dbx.links.delete(entry[0]);
    dbx.revoked.push(b.url);
    log(`dropbox stand-in: link removed for ${entry[0]}`);
    return json(res, 200, null);
  }
  if (p === "/2/auth/token/revoke") return json(res, 200, null);
  return json(res, 404, { error_summary: `not in the stand-in: ${p}` });
}

// ---- Sondage Studio state
const studio = {
  bank: +(process.env.CASSETTES ?? 3),
  cassettes: [],
  appointments: [],
  emails: [],
  checkouts: [],
  extraSpeakers: [],
};
const FRAMES = ["habitus", "formation", "vocation", "avocation", "kinship", "contemplation"];
const KINDS = { capsule: "Voice Capsule", season: "Season", solo: "Solo addendum" };
function issueCassette(kind = "capsule", episode = null) {
  const number = studio.cassettes.filter((c) => c.kind === kind).length + 1;
  const c = { id: 500 + studio.cassettes.length + 1, kind, episode: kind === "season" ? episode || "formation" : null, number, status: "issued",
    label: `${KINDS[kind]}${kind === "season" ? ` · ${(episode || "formation")[0].toUpperCase()}${(episode || "formation").slice(1)}` : ""}, Sitting ${String(number).padStart(2, "0")}`,
    metadata: { speaker_birthdate: null, speaker_location: null, speaker_biography: null, cls_name: users.historian.name, cls_certification_number: "CLS-0007", cls_certification_expires_on: "2027-12-31", cls_degrees: "PhD" }, pdf: null };
  studio.cassettes.push(c);
  return c;
}
function metadataFields(c) {
  const m = c.metadata;
  return { cassette: c.label, kind: KINDS[c.kind], episode: c.episode, sitting: c.number,
    speaker: { name: users.fellow.name, date_of_birth: m.speaker_birthdate, location_during_interview: m.speaker_location, biography: m.speaker_biography },
    cls: { name: m.cls_name, certification_number: m.cls_certification_number, certification_expires: m.cls_certification_expires_on, degrees: m.cls_degrees } };
}
// "2027-02-02" "10:00" "America/New_York" → ISO, using the zone's offset at that moment.
function zonedIso(date, time, zone) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone || "UTC", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(guess).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return new Date(guess + (guess - asUtc)).toISOString();
}
const cassetteJson = (c) => ({ id: c.id, kind: c.kind, episode: c.episode, sitting: c.number, label: c.label, status: c.status, metadata_complete: !!c.pdf, speaker: { id: 1, name: users.fellow.name } });
const apptJson = (a) => ({ id: a.id, scheduled_at: a.scheduled_at, time_zone: a.time_zone, speaker: { id: 1, name: users.fellow.name }, cls: { name: users.historian.name }, status: "scheduled" });
const allAppointments = () => [...(meeting.status === "scheduled" ? [{ id: meeting.id, scheduled_at: meeting.scheduled_at, time_zone: "America/New_York" }] : []), ...studio.appointments];
function speakerDashboard() {
  return {
    role: "speaker", user: { id: users.fellow.id, name: users.fellow.name, email: users.fellow.email },
    speaker: { name: users.fellow.name, surname: "Ruiz", given: "Eleanor", liaison: { name: "Marco Ruiz", email: "marco@example.com", relationship: "son" } },
    cls: { name: users.historian.name },
    appointments: allAppointments().map(apptJson),
    cassettes_in_hand: studio.cassettes.filter((c) => c.status === "issued").map(cassetteJson),
    filed: studio.cassettes.filter((c) => c.status === "filed").map(cassetteJson),
    sitting: { side_minutes: sideMinutes, sides, pause_limit_seconds: +(process.env.PAUSE_LIMIT || 600), destinations_required: 3 },
  };
}
function clsDashboard() {
  return {
    role: "cls", user: { id: users.historian.id, name: users.historian.name, email: users.historian.email },
    cls: { name: users.historian.name, certification_number: "CLS-0007", certification_expires_on: "2027-12-31", degrees: "PhD", certified: true },
    cassettes_in_bank: studio.bank,
    prices: { one_cents: 5000, ten_cents: 40000, online: true },
    speakers: [{ id: 1, name: users.fellow.name, email: users.fellow.email, given: "Eleanor", surname: "Ruiz", liaison: "Marco Ruiz", cassettes_in_hand: studio.cassettes.filter((c) => c.status === "issued").length, filed: studio.cassettes.filter((c) => c.status === "filed").length }, ...studio.extraSpeakers],
    cassettes: studio.cassettes.map(cassetteJson).reverse(),
    appointments: allAppointments().map(apptJson),
    frames: FRAMES,
  };
}
if (process.env.STUDIO_CASSETTE) for (const k of process.env.STUDIO_CASSETTE.split(",")) {
  const c = issueCassette(k, "formation");
  c.metadata = { speaker_birthdate: "1941-03-02", speaker_location: "Boston, Massachusetts", speaker_biography: "Taught school for forty years.", cls_name: users.historian.name, cls_certification_number: "CLS-0007", cls_certification_expires_on: "2027-12-31", cls_degrees: "PhD" };
  c.pdf = Buffer.from("%PDF-1.4\n% Sondage technical manifest (test)\n");
  c.pdfName = "technical-manifest.pdf";
}

const authed = (req) => tokens.has((req.headers.authorization || "").replace("Bearer ", ""));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (p.startsWith("/dbx/")) return dropboxStandin(req, res, p.slice(4));
  // A Speaker's one-time setup code, from their CLS (mirrors Api::V1::PairingsController).
  if (p === "/api/v1/pair" && req.method === "POST") {
    const b = await body(req);
    if (String(b.code || "").toUpperCase() !== resounder.setupCode) return json(res, 422, { error: "That code isn't right. Check it with your Legacy Scholar; each code works once." });
    const t = crypto.randomBytes(20).toString("hex");
    tokens.set(t, "fellow");
    resounder.setupCode = null; // used up
    log("Speaker paired with a setup code");
    const u = users.fellow;
    return json(res, 201, { token: t, user: { id: u.id, name: u.name, email: u.email, role: u.role } });
  }
  if (p === "/api/v1/session" && req.method === "POST") {
    const b = await body(req);
    const u = [users.fellow, users.heir, users.historian].find((x) => x && x.email === b.email && x.password === b.password);
    if (!u) return json(res, 401, { error: "That email and password don't match." });
    const t = crypto.randomBytes(20).toString("hex");
    tokens.set(t, u.role);
    log(`desktop signed in (${u.role})`);
    return json(res, 201, { token: t, user: { id: u.id, name: u.name, email: u.email, role: u.role } });
  }
  if (p.startsWith("/api/") && !authed(req)) return json(res, 401, { error: "Please sign in again." });
  if (p === "/api/v1/session" && req.method === "DELETE") return json(res, 204, {});
  // ---- Sondage Studio (mirrors Api::V1::StudioController and friends)
  const role = tokens.get((req.headers.authorization || "").replace("Bearer ", ""));
  if (p === "/api/v1/studio") return json(res, 200, role === "historian" ? clsDashboard() : speakerDashboard());
  if (p === "/api/v1/appointments" && req.method === "POST") {
    const b = await body(req);
    if (!Array.isArray(b.slots) || b.slots.length < 1 || b.slots.length > 6) return json(res, 422, { error: "Schedule between one and 6 interviews at a time." });
    const made = b.slots.map((sl) => {
      const a = { id: 200 + studio.appointments.length + 1, scheduled_at: zonedIso(sl.date, sl.time, sl.time_zone), time_zone: sl.time_zone };
      studio.appointments.push(a);
      studio.emails.push({ to: users.fellow.email, subject: `Your interview with ${users.historian.name} on ${sl.date}` });
      return a;
    });
    log(`scheduled ${made.length} interview(s); the Speaker is emailed`);
    return json(res, 201, { appointments: made });
  }
  let sm;
  if ((sm = p.match(/^\/api\/v1\/appointments\/(\d+)$/)) && req.method === "DELETE") {
    studio.appointments = studio.appointments.filter((a) => String(a.id) !== sm[1]);
    return json(res, 200, { ok: true });
  }
  if (p === "/api/v1/cassettes/checkout" && req.method === "POST") {
    const b = await body(req);
    studio.checkouts.push(b.quantity);
    return json(res, 200, { url: `http://localhost:3999/test/stripe?quantity=${b.quantity}` });
  }
  if (p === "/api/v1/cassettes" && req.method === "POST") {
    const b = await body(req);
    if (studio.bank < 1) return json(res, 422, { error: "You have no cassettes left. Buy more first." });
    studio.bank -= 1;
    const c = issueCassette(b.kind, b.episode);
    log(`issued ${c.label}; ${studio.bank} left in the bank`);
    return json(res, 201, { cassette: { id: c.id, label: c.label }, cassettes_in_bank: studio.bank });
  }
  if (p === "/api/v1/speakers" && req.method === "POST") {
    const b = await body(req);
    studio.extraSpeakers.push({ id: 10 + studio.extraSpeakers.length, name: b.speaker?.name, email: b.speaker?.email, cassettes_in_hand: 0, filed: 0 });
    return json(res, 201, { speaker: { id: 10, name: b.speaker?.name }, setup_code: "WXYZ-6789" });
  }
  if ((sm = p.match(/^\/api\/v1\/speakers\/(\d+)\/setup_code$/))) return json(res, 200, { setup_code: "WXYZ-6789" });
  if ((sm = p.match(/^\/api\/v1\/cassettes\/(\d+)\/(metadata|technical_manifest|started|filed)$/))) {
    const c = studio.cassettes.find((x) => String(x.id) === sm[1]);
    if (!c) return json(res, 404, { error: "Not found" });
    if (sm[2] === "metadata" && req.method === "PATCH") {
      const b = await body(req);
      Object.assign(c.metadata, b.metadata || {});
      if (b.technical_manifest?.base64) { c.pdf = Buffer.from(b.technical_manifest.base64, "base64"); c.pdfName = b.technical_manifest.name; }
      log(`metadata saved for ${c.label}${c.pdf ? " (with the technical manifest)" : ""}`);
    }
    if (sm[2] === "metadata") return json(res, 200, { fields: metadataFields(c), complete: !!c.pdf && Object.values(c.metadata).every(Boolean), technical_manifest: c.pdf ? c.pdfName : null, purged: !!c.purged });
    if (sm[2] === "technical_manifest") {
      if (!c.pdf) return json(res, 404, { error: "Not found" });
      res.writeHead(200, { "Content-Type": "application/pdf" });
      return res.end(c.pdf);
    }
    if (sm[2] === "started") { if (c.status === "issued") { c.status = "recording"; log(`${c.label}: the Speaker pressed Record (the cassette is used)`); } return json(res, 200, { ok: true }); }
    const b = await body(req);
    if (c.status !== "filed") {
      c.status = "filed";
      c.filed = b;
      if (c.kind !== "solo") meeting.status = "sealed";
      c.purged = true;
      c.metadata.speaker_biography = null;
      c.pdf = null;
      studio.emails.push({ to: users.fellow.email, cc: "marco@example.com", subject: "Your recording is filed" });
      log(`${c.label} filed (${b.ended_reason}); emailed the Speaker, copy to the Family Liaison; Sondage's copy of the metadata deleted`);
    }
    return json(res, 200, { ok: true });
  }
  if (p === "/api/v1/web_login" && req.method === "POST") return json(res, 200, { url: "http://localhost:3999/room" });
  if (p === "/api/v1/me") {
    return json(res, 200, {
      user: { id: 3, name: users.fellow.name, email: users.fellow.email, role: "fellow" },
      features, sitting: { minutes: sittingMinutes, side_minutes: sideMinutes, sides, pause_limit_seconds: resounder.pauseLimit, destinations_required: resounder.destinationsRequired }, storage: { dropbox_app_key: process.env.DROPBOX_APP_KEY || null },
      partners: [
        { makes: "A vinyl record", blurb: "One side of the record for each side of the cassette.", name: null },
        { makes: "A cassette", blurb: "A real tape, duplicated in real time.", name: null },
        { makes: "A thumb drive", blurb: "The record-ready files and their record, to keep in a drawer.", name: null },
        { makes: "A bound transcript", blurb: "Every word, typed by a person and bound as a book.", name: null },
      ],
      fellow: { id: 1, name: users.fellow.name, stage: "interview", season: { key: "2027-ruiz-eleanor", given_name: "Eleanor", surname: "Ruiz", convocation_year: 2027 },
        liaison: resounder.liaison, addenda: { allocated: resounder.addendaAllocated, used: addenda.length }, signing_public_key: users.fellow.signing_public_key, age_recipient: fellow.age_recipient,
        safety_contacts: safety.contacts.map(({ id, name, email, role, heir }) => ({ id, name, email, role, heir: !!heir })), pending_recovery_id: safety.recoveries.find((r) => r.status === "pending")?.id || null,
        historian: hist.matched?.name || null, journal_prompts_waiting: waitingPrompts().length, next_journal_prompt: waitingPrompts()[0] || null, journal_entries_count: jr.entries.length,
        last_journal_entry: jr.entries.length ? (({ written_on, body, voice }) => ({ written_on, body: (body || "").slice(0, 600), voice: !!voice }))(jr.entries[jr.entries.length - 1]) : null },
      orders: orderJson(),
      interviews: [{ ...meeting, ...(features.includes("sealed_capsules") ? { part: 1, parts: 1 } : { part: 3, sitting: 3, parts: 3 }), historian: { name: users.historian.name, signing_public_key: users.historian.signing_public_key }, capsule: null, ...iceFor(3) },
        ...addenda.map((a) => ({ ...a, historian: null }))],
    });
  }
  if (p === "/api/v1/keys" && req.method === "PUT") {
    const b = await body(req);
    users.fellow.signing_public_key = b.signing_public_key;
    fellow.age_recipient = b.age_recipient;
    if (b.sondage_share) { safety.sondageShare = b.sondage_share; safety.contacts = b.safety_contacts.map((c, i) => ({ ...c, id: i + 1, heir: false })); }
    log("safety copies registered:", safety.contacts.map((c) => `${c.name} (${c.role})`).join(", "));
    log("fellow key registered", b.signing_public_key.slice(0, 12));
    return json(res, 200, { ok: true });
  }
  if (p === "/api/v1/fellow/timeline") return json(res, 200, sample);
  if (p === "/api/v1/journal" && req.method === "GET") {
    return json(res, 200, { entries: [...jr.entries].reverse().map(({ versions, ...e }) => e), prompts: waitingPrompts(), eras: sample.eras.map(({ id, title, start_year, end_year, startYear, endYear }) => ({ id, title, start_year: start_year ?? startYear, end_year: end_year ?? endYear })), historian: hist.matched?.name || "Dr. Samuel Reyes" });
  }
  if (p === "/api/v1/journal" && req.method === "POST") {
    const e = { id: jr.nextId++, written_on: new Date().toISOString().slice(0, 10), body: "", shared_with_historian: false, era: null, prompt: null, voice: null };
    const err = saveEntry(e, await body(req));
    if (err) return json(res, 422, { error: err });
    jr.entries.push(e);
    log(`journal: new entry ${e.id}${e.voice ? ` with voice (${e.voice.bytes} bytes, ${e.voice.content_type})` : ""}${e.shared_with_historian ? ", shared" : ", private"}`);
    return json(res, 201, e);
  }
  let jm, jm2;
  if ((jm = p.match(/^\/api\/v1\/journal\/prompts\/(\d+)\/dismiss$/))) { const pr = jr.prompts.find((r) => r.id === +jm[1]); if (pr) pr.dismissed = true; return json(res, 204, {}); }
  if ((jm = p.match(/^\/api\/v1\/journal\/(\d+)\/versions$/))) {
    const e = jr.entries.find((r) => r.id === +jm[1]);
    return e ? json(res, 200, { versions: e.versions || [] }) : json(res, 404, { error: "Not found" });
  }
  if ((jm = p.match(/^\/api\/v1\/journal\/(\d+)\/voice$/))) {
    const v = jr.voices.get(+jm[1]);
    if (!v) return json(res, 404, { error: "Not found" });
    res.writeHead(200, { "Content-Type": v.type });
    return res.end(v.bytes);
  }
  if ((jm = p.match(/^\/api\/v1\/journal\/(\d+)$/))) {
    const e = jr.entries.find((r) => r.id === +jm[1]);
    if (!e) return json(res, 404, { error: "Not found" });
    if (req.method === "DELETE") { jr.entries = jr.entries.filter((r) => r !== e); jr.voices.delete(e.id); log(`journal: deleted ${e.id}`); return json(res, 204, {}); }
    const err = saveEntry(e, await body(req));
    if (err) return json(res, 422, { error: err });
    log(`journal: changed ${e.id}: ${JSON.stringify(e.body)} (${e.versions_count} earlier version${e.versions_count === 1 ? "" : "s"} kept)`);
    const { versions, ...out } = e;
    return json(res, 200, out);
  }
  if (p === "/api/v1/historians") return json(res, 200, { matched: hist.matched, seeking: hist.seeking, intro: hist.intro, languages: hist.languages, max_choices: 3, historians: hist.list });
  if ((jm = p.match(/^\/api\/v1\/historians\/(\d+)\/choose$/))) {
    const h = hist.list.find((r) => r.id === +jm[1]);
    if (!h) return json(res, 404, { error: "Not found" });
    if (req.method === "POST" && hist.list.filter((r) => r.chosen).length >= 3) return json(res, 422, { error: "You can choose up to 3 historians" });
    h.chosen = req.method === "POST";
    if (h.chosen) hist.seeking = true;
    log(`matching: fellow ${h.chosen ? "chose" : "withdrew"} ${h.name}${h.chosen && h.wants_you ? " (mutual: admins emailed)" : ""}`);
    return json(res, 200, { chosen: h.chosen, mutual: h.chosen && h.wants_you });
  }
  if (p === "/api/v1/match_intro") { const b = await body(req); hist.intro = b.fellow.match_intro; hist.languages = b.fellow.languages; log("matching: intro saved"); return json(res, 204, {}); }
  if (p === "/test/confirm-match") { const h = hist.list.find((r) => r.chosen && r.wants_you); hist.matched = { ...h }; delete hist.matched.chosen; delete hist.matched.wants_you; log(`matching: admin confirmed ${h.name}`); return json(res, 200, {}); }
  // First version: the Senior Fellow's app reports the Sitting, and Sondage emails them.
  let im;
  if ((im = p.match(/^\/api\/v1\/interviews\/(\d+)\/(sitting|started|report|lsp_filed)$/)) && req.method === "POST") {
    const mt = findMeeting(im[1]);
    if (!mt) return json(res, 404, { error: "Not found" });
    const b = await body(req);
    if (im[2] === "started") {
      // The first Record press spends the recording's credit.
      if (!mt.recording_started_at) { mt.recording_started_at = new Date().toISOString(); log(`recording ${mt.id} started: credit spent`); }
      return json(res, 200, { ok: true });
    }
    if (im[2] === "report") {
      reports.push({ meeting: mt.id, report: b.report });
      mt.lsp_status = "waiting";
      log(`audio report for ${mt.id}: ${b.report?.verdict}; the LSP is emailed`);
      return json(res, 200, { ok: true });
    }
    if (im[2] === "lsp_filed") { mt.lsp_filed = true; log(`the LSP's confirmation for ${mt.id} is filed in the archive`); return json(res, 200, { ok: true }); }
    if (!b.started_at || !b.ended_at) return json(res, 400, { error: "started_at and ended_at are required" });
    const first = mt.status !== "sealed";
    mt.status = "sealed";
    mt.recorded_at = b.started_at;
    mt.ended_reason = b.ended_reason || "completed";
    if (first) { sittingsReported.push({ ...b, meeting: mt.id }); log(`recording ${mt.id} reported (${mt.ended_reason}); confirmation email to ${users.fellow.email}: ${b.started_at} to ${b.ended_at}`); }
    return json(res, 200, { ok: true, emailed: first });
  }
  // The Speaker records on their own: a private addendum, numbered here.
  if (p === "/api/v1/addenda" && req.method === "POST") {
    if (addenda.length >= resounder.addendaAllocated) return json(res, 422, { error: "No private addenda left. Your Legacy Scholar can allow more." });
    const a = { id: 100 + addenda.length + 1, title: "Private addendum", media_type: "audio", status: "scheduled", scheduled_at: null, accession_type: "private_addendum", number: addenda.length + 1, lsp_status: null, lsp_filed: false };
    addenda.push(a);
    log(`private addendum ${a.number} opened (${addenda.length} of ${resounder.addendaAllocated})`);
    return json(res, 201, { interview: { ...a, historian: null } });
  }
  if (p === "/test/reports") return json(res, 200, { reports, meeting, addenda });
  if (p === "/test/studio") return json(res, 200, { ...studio, cassettes: studio.cassettes.map(({ pdf, ...c }) => ({ ...c, hasPdf: !!pdf })) });
  if (p === "/test/studio/issue" && req.method === "POST") {
    const b = await body(req);
    const c = issueCassette(b.kind, b.episode);
    if (b.metadata) Object.assign(c.metadata, b.metadata);
    if (b.pdf) { c.pdf = Buffer.from("%PDF-1.4\n% Sondage technical manifest (test)\n"); c.pdfName = "technical-manifest.pdf"; }
    return json(res, 200, { id: c.id });
  }
  // Stands in for the LSP pressing Confirm on their page.
  if (p === "/test/lsp" && req.method === "POST") {
    const b = await body(req);
    const mt = findMeeting(b.meeting || 1);
    Object.assign(mt, { lsp_status: b.status || "confirmed", lsp_note: b.note || null, lsp_confirmed_at: new Date().toISOString(), lsp: { name: "Ana Ortiz", certification_number: "LSP-0042" }, lsp_filed: false });
    log(`LSP ${mt.lsp_status} recording ${mt.id}`);
    return json(res, 200, {});
  }
  if (p === "/test/sittings") return json(res, 200, { sittings: sittingsReported, meeting });
  if (p === "/api/v1/orders/1042/files" && req.method === "POST" && order) {
    const b = await body(req);
    Object.assign(order, { share_url: b.share_url || null, folder: b.folder, files: b.files, status: "files_sent", link_removed_at: null });
    log(`order ${order.id}: files shared (${b.files.length}): ${b.share_url}; email to the producer`);
    return json(res, 200, { ok: true });
  }
  if (p === "/api/v1/orders/1042/link_removed" && req.method === "POST" && order) {
    order.link_removed_at = new Date().toISOString();
    order.share_url = null;
    log(`order ${order.id}: the app says the link is down`);
    return json(res, 200, { ok: true });
  }
  if (p === "/api/v1/orders/1042/problem" && req.method === "POST") { const b = await body(req); log(`order 1042: the app couldn't send it yet: ${b.error}`); return json(res, 200, { ok: true }); }
  if (p === "/test/order") return json(res, 200, { order, dropbox: { links: [...dbx.links], revoked: dbx.revoked } });
  if (p === "/test/order/received" && req.method === "POST") { order.status = "received"; order.received_at = new Date().toISOString(); log(`order ${order.id}: the producer has the files`); return json(res, 200, {}); }
  if (p === "/api/v1/interviews/1/capsule" && req.method === "POST") {
    const { receipt } = await body(req);
    const sigs = receipt.signatures;
    const ok = sigs.some((s) => s.role === "fellow" && s.publicKey === users.fellow.signing_public_key) && sigs.some((s) => s.role === "historian" && s.publicKey === users.historian.signing_public_key);
    if (!ok) return json(res, 422, { error: "The receipt's signatures don't match the registered keys." });
    state.receipt = receipt;
    meeting.status = "sealed";
    
    log("capsule receipt stored", receipt.manifestSha256.slice(0, 16));
    return json(res, 201, { ok: true });
  }
  // ---- recovery (mirrors Api::V1::RecoveriesController)
  const recPayload = (r) => ({ id: r.id, status: r.status, release_after: new Date().toISOString(),
    contacts: safety.contacts.map((c) => ({ name: c.name, role: c.role, approved: r.approvals.some((a) => a.sha === c.piece_sha256), blocked: r.blockedBy === c.piece_sha256 })),
    // As in the Rails app: helpers' pieces reach the new computer only once Sondage's is released.
    pieces: r.released && r.status === "pending" ? r.approvals.map((a) => ({ from: a.name, encrypted_piece: a.encrypted_piece })) : [],
    sondage: { released: r.released, piece: r.released && r.status === "pending" ? safety.sondageShare : null } });
  if (p === "/api/v1/recoveries" && req.method === "POST") {
    const b = await body(req);
    safety.recoveries.forEach((r) => r.status === "pending" && (r.status = "cancelled"));
    const r = { id: safety.recoveries.length + 1, recipient: b.recipient, status: "pending", approvals: [], released: false, created: new Date().toISOString(), client: b.client };
    safety.recoveries.push(r);
    log("recovery requested", r.id, "— emails would go to", safety.contacts.map((c) => c.email).join(", "));
    return json(res, 201, recPayload(r));
  }
  let m;
  if ((m = p.match(/^\/api\/v1\/recoveries\/(\d+)(\/complete)?$/))) {
    const r = safety.recoveries.find((x) => x.id === +m[1]);
    if (!r) return json(res, 404, { error: "Not found" });
    if (m[2]) { r.status = "complete"; log("recovery complete", r.id); return json(res, 200, { ok: true }); }
    return json(res, 200, recPayload(r));
  }
  // ---- after a Fellow's death
  if (p === "/api/v1/heirs" && req.method === "PUT") {
    const b = await body(req);
    safety.contacts.forEach((c) => (c.heir = c.role === "family" && b.heir_contact_ids.includes(c.id)));
    log("heirs chosen:", safety.contacts.filter((c) => c.heir).map((c) => c.name).join(", ") || "none");
    return json(res, 200, { heirs: safety.contacts.filter((c) => c.heir).map(({ id, name }) => ({ id, name })) });
  }
  const isHeir = () => tokens.get((req.headers.authorization || "").replace("Bearer ", "")) === "heir";
  if (p === "/api/v1/inheritances") {
    if (!isHeir()) return json(res, 403, { error: "forbidden" });
    const r = safety.recoveries.filter((x) => x.inheritance).at(-1);
    return json(res, 200, { inheritances: ["confirmed", "complete"].includes(claim.status) ? [{ id: 1, status: claim.status, release_after: claim.release_after, fellow: { id: 1, name: users.fellow.name, age_recipient: fellow.age_recipient, signing_public_key: users.fellow.signing_public_key }, recovery: r ? { id: r.id, status: r.status } : null }] : [] });
  }
  if (p === "/api/v1/inheritances/1/recovery" && req.method === "POST") {
    const b = await body(req);
    safety.recoveries.forEach((r) => r.status === "pending" && (r.status = "cancelled"));
    const r = { id: safety.recoveries.length + 1, recipient: b.recipient, status: "pending", approvals: [], released: false, created: new Date().toISOString(), client: b.client, inheritance: true };
    safety.recoveries.push(r);
    log("heir asked for the key (recovery", r.id + ")");
    return json(res, 201, { id: r.id, status: r.status, release_after: claim.release_after });
  }
  if ((jm2 = p.match(/^\/api\/v1\/inheritances\/1\/recovery\/(\d+)(\/complete)?$/))) {
    const r = safety.recoveries.find((x) => x.id === +jm2[1] && x.inheritance);
    if (!r) return json(res, 404, { error: "Not found" });
    if (jm2[2]) { r.status = "complete"; claim.status = "complete"; log("heir has the key"); return json(res, 200, { ok: true }); }
    const heirSha = claim.contactSha;
    return json(res, 200, { id: r.id, status: r.status, release_after: claim.release_after, approved_by_you: r.approvals.some((a) => a.sha === heirSha),
      // As in the Rails app: only the heir's own piece, and only the unlocking half of Sondage's.
      pieces: r.released && r.status === "pending" ? r.approvals.filter((a) => a.sha === heirSha).map((a) => ({ encrypted_piece: a.encrypted_piece })) : [],
      sondage: { released: r.released, piece: r.released && r.status === "pending" ? unlockingHalf(safety.sondageShare) : null } });
  }
  if (p === "/test/confirm-death" && req.method === "POST") { claim.status = "confirmed"; claim.release_after = new Date().toISOString(); log("admin confirmed the death"); return json(res, 200, {}); }

  if (p === "/safety") return file(res, new URL("./safety.html", import.meta.url).pathname);
  if (p.startsWith("/safety/") && req.method === "POST") {
    const b = await body(req);
    const c = safety.contacts.find((x) => x.piece_sha256 === b.piece_sha256);
    if (!c) return json(res, 404, { error: "This safety link isn't recognised." });
    const r = safety.recoveries.find((x) => x.status === "pending");
    const active = ["reported", "confirmed"].includes(claim.status);
    if (p === "/safety/lookup") return json(res, 200, { contact: { name: c.name, role: c.role, heir: !!c.heir }, fellow: { name: users.fellow.name, deceased: claim.status && claim.status !== "reported" && claim.status !== "refused" },
      recovery: r && { id: r.id, requested_at: r.created, client: r.client, recipient: r.recipient, already_approved: r.approvals.some((a) => a.sha === c.piece_sha256), inheritance: r.inheritance ? { heir: safety.contacts.find((x) => x.piece_sha256 === claim.contactSha)?.name, mine: c.piece_sha256 === claim.contactSha } : false },
      inheritance: active ? { status: claim.status, reported_by: safety.contacts.find((x) => x.piece_sha256 === claim.contactSha)?.name } : null,
      can_report_death: !!c.heir && !claim.status });
    if (p === "/safety/report_death") {
      if (!c.heir) return json(res, 403, { error: "Only someone chosen can tell us here." });
      Object.assign(claim, { status: "reported", contactSha: c.piece_sha256 });
      log(`${c.name} reported the death; admins and the Fellow's own address emailed`);
      return json(res, 200, { ok: true });
    }
    if (!r || r.id !== b.recovery_id) return json(res, 404, { error: "There's no request right now." });
    if (p === "/safety/approve" && r.inheritance && c.piece_sha256 !== claim.contactSha) return json(res, 403, { error: "Only the heir needs to confirm this." });
    if (p === "/safety/approve") { if (!r.approvals.some((a) => a.sha === c.piece_sha256)) r.approvals.push({ sha: c.piece_sha256, name: c.name, encrypted_piece: b.encrypted_piece }); log("approved by", c.name); return json(res, 200, { ok: true }); }
    if (p === "/safety/deny") { r.status = "blocked"; r.blockedBy = c.piece_sha256; log("blocked by", c.name); return json(res, 200, { ok: true }); }
  }
  // Stands in for an admin pressing "Release Sondage's safety copy"
  if (p === "/test/release" && req.method === "POST") {
    const r = safety.recoveries.find((x) => x.status === "pending");
    if (r) r.released = true;
    log("admin released Sondage's copy");
    return json(res, 200, { ok: !!r });
  }
  if (p === "/signing_key" && req.method === "PATCH") {
    const b = await body(req);
    users.historian.signing_public_key = b.signing_public_key;
    log("historian key registered", b.signing_public_key.slice(0, 12));
    return json(res, 200, { ok: true });
  }
  if (p === "/room") {
    const ice = iceFor(2);
    let html = fs.readFileSync(new URL("./room.html", import.meta.url), "utf8").replace('data-media-type="audio"', `data-media-type="${meeting.media_type}"`)
      .replace('data-ice-servers="[]"', `data-ice-servers="${JSON.stringify(ice.ice_servers).replace(/"/g, "&quot;")}" data-relay-only="${ice.relay_only}" data-features="${features.join(",")}" data-minutes="${sittingMinutes}" data-side-minutes="${sideMinutes}" data-sides="${sides}"`);
    if (meeting.media_type === "video") html = html.replace('class="stage audio-only"', 'class="stage "');
    // As the Rails view does (meetings/room.html.erb): the first version's own words.
    if (!features.includes("sealed_capsules")) html = html.replace(/<p class="small muted">You start and end the recording\.[^<]*<\/p>/,
      `<p class="small muted">Like a cassette: Eleanor presses Record when you're both ready, and can Pause. Each side runs up to ${sideMinutes >= 1 ? Math.round(sideMinutes) + " minutes" : Math.round(sideMinutes * 60) + " seconds"} and stops by itself; after a short break, Eleanor presses Record for the next side. Your voice is recorded here, uncompressed, and sent piece by piece to Eleanor's computer; this page keeps each piece only until their computer confirms it.</p>`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(html);
  }
  if (p === "/timeline") return file(res, new URL("./timeline.html", import.meta.url).pathname);
  if (p.startsWith("/sondage/v/")) return file(res, path.join(ROOT, "web/public/sondage", p.split("/").slice(4).join("/")));
  if (p.startsWith("/sondage/")) return file(res, path.join(ROOT, "web/public", p));
  if (p === "/assets/application.css") return file(res, path.join(ROOT, "web/app/assets/stylesheets/application.css"));
  if (p === "/assets/room.css") return file(res, path.join(ROOT, "web/app/assets/stylesheets/room.css"));
  if (p === "/assets/timeline.css") return file(res, path.join(ROOT, "web/app/assets/stylesheets/timeline.css"));
  if (p === "/assets/actioncable.esm.js") return file(res, path.join(ROOT, "desktop/node_modules/@rails/actioncable/app/assets/javascripts/actioncable.esm.js"));
  if (p.startsWith("/seed_images/")) return file(res, path.join(ROOT, "web/db", p));
  json(res, 404, { error: "not found" });
});

// ---- Action Cable protocol (actioncable-v1-json)
const wss = new WebSocketServer({ server, path: "/cable", handleProtocols: (protos) => (protos.has("actioncable-v1-json") ? "actioncable-v1-json" : false) });
const subs = new Map(); // ws -> [{identifier, interviewId}]
wss.on("connection", (ws, req) => {
  const token = new URL(req.url, "http://x").searchParams.get("token");
  const role = token && tokens.has(token) ? "fellow" : "historian";
  ws.send(JSON.stringify({ type: "welcome" }));
  const ping = setInterval(() => ws.readyState === 1 && ws.send(JSON.stringify({ type: "ping", message: Math.floor(Date.now() / 1000) })), 3000);
  ws.on("close", () => { clearInterval(ping); subs.delete(ws); });
  ws.on("message", (raw) => {
    const m = JSON.parse(raw);
    const id = JSON.parse(m.identifier);
    if (m.command === "subscribe") {
      subs.set(ws, [...(subs.get(ws) || []), { identifier: m.identifier, interviewId: String(id.interview_id) }]);
      ws.send(JSON.stringify({ identifier: m.identifier, type: "confirm_subscription" }));
      log(role, "subscribed to interview", id.interview_id);
    } else if (m.command === "message") {
      const data = JSON.parse(m.data);
      const payload = { ...data.payload, from: role };
      if (!["ping", "ready", "offer", "answer", "ice", "bye"].includes(payload.type)) return;
      if (payload.type !== "ice") log(role, "->", payload.type);
      for (const [other, list] of subs) for (const s of list) if (s.interviewId === String(id.interview_id)) other.send(JSON.stringify({ identifier: s.identifier, message: payload }));
    }
  });
});

server.listen(PORT, () => log(`stand-in server on http://localhost:${PORT}`));
