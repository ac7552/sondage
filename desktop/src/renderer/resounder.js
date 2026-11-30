// Sondage Resounder: the Speaker's app in Stephen's four moments.
//   Plug In        Recording destination: at least three places, and the Family Liaison
//   Record It      the home page: the next recording, recording on your own, the archive door
//   File Away      saving (in app.js: endAndDeliver), with the archive's words scrolling by
//   Press Further  information only: what the recordings can become
// app.js hands this module its helpers once (init), so both share one state.

let $, $$, esc, S, state, show, on, pad2, dayWord, longTime, sideSeconds, sidesCount, connectDropbox;
export function init(h) {
  ({ $, $$, esc, S, state, show, on, pad2, dayWord, longTime, sideSeconds, sidesCount, connectDropbox } = h);
}

export const FRAME_WORDS = { habitus: "Habitus", formation: "Formation", vocation: "Vocation", avocation: "Avocation", kinship: "Kinship", contemplation: "Contemplation" };

// What a recording is called, in words: "Voice Capsule", "Season episode · Formation", "Private addendum 02".
export function recordingWords(iv) {
  if (!iv) return "";
  const t = iv.accession_type || "voice_capsule";
  if (t === "season_episode") return `Season episode · ${FRAME_WORDS[iv.episode] || iv.episode || ""}`;
  if (t === "private_addendum") return `Private addendum ${pad2(iv.number)}`;
  return `Voice Capsule${iv.number > 1 ? ` ${pad2(iv.number)}` : ""}`;
}
export const recordingArgs = (iv) => ({ type: iv.accession_type || "voice_capsule", number: iv.number || iv.sitting || iv.part || 1, episode: iv.episode || null });

// ---------------------------------------------------------------- Plug In

// Where every recording goes. At least three places, and the Family Liaison can see them.
export async function destinations() {
  const folder = await S.folder.status().catch(() => ({ mirrors: [], options: [] }));
  const storage = await S.storage.status().catch(() => ({}));
  const places = [{ kind: "primary", label: folder.synced ? `Your ${folder.synced.label} folder` : "This computer", sub: folder.archiveDir, ok: !!folder.archiveDir }];
  for (const m of folder.mirrors || []) {
    const warn = !m.reachable ? "Not plugged in or not reachable right now." : m.last && !m.last.ok ? m.last.error : null;
    places.push({ kind: "mirror", label: m.synced ? `Your ${m.synced.label} folder` : m.label, sub: m.path, ok: !warn, warn, path: m.path });
  }
  if (storage.connected) places.push({ kind: "dropbox", label: "Your Dropbox", sub: storage.email || "Connected", ok: true });
  const need = Number(state.me?.sitting?.destinations_required) || 3;
  const liaison = state.me?.fellow?.liaison || null;
  const count = places.filter((p) => p.ok).length;
  return { places, need, count, liaison, folder, storage, ready: count >= need && !!liaison?.shared_at };
}

export async function loadDestinations() {
  show("destinations");
  const d = await destinations();
  const row = (ok, label, sub, extra = "", warn = false) => `<li class="${ok ? "done" : warn ? "warn" : ""}"><span class="mark">${ok ? "✓" : warn ? "!" : "…"}</span><span>${esc(label)}<span class="sub">${esc(sub || "")}</span></span>${extra}</li>`;
  const rows = d.places.map((p) => row(p.ok, p.label, p.warn || p.sub, p.kind === "mirror" ? `<button class="quiet" data-remove-mirror="${esc(p.path)}">Remove</button>` : "", !!p.warn));
  for (let i = d.places.length; i < d.need; i++) rows.push(row(false, `Place ${i + 1}`, "Not set up yet: a Google Drive or Dropbox folder, or an external drive."));
  const l = d.liaison;
  rows.push(row(!!l?.shared_at, l ? `Your Family Liaison: ${l.name}${l.relationship ? ` (${l.relationship})` : ""}` : "Your Family Liaison",
    l?.shared_at ? `Can see your archive folder since ${new Date(l.shared_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.` : l ? "Your Legacy Scholar will share your archive folder with them." : "Your Legacy Scholar will ask you who this is."));
  $("#dest-list").innerHTML = rows.join("");
  $("#dest-summary").textContent = d.ready ? "All set. Every recording will be kept in each of these places." : `${d.count} of ${d.need} places${l?.shared_at ? "" : ", and your Family Liaison"}. You can record once these are done.`;
  const options = (d.folder.options || []).filter((o) => o.path !== d.folder.synced?.path && !(d.folder.mirrors || []).some((m) => m.path.startsWith(o.path)));
  $("#dest-add").innerHTML = options.map((o) => `<button data-add-mirror="${esc(o.path)}">Also keep a copy in my ${esc(o.label)}</button>`).join("")
    + `<button data-add-mirror="">Also keep a copy on a drive or folder…</button>`
    + (d.storage.available && !d.storage.connected ? `<button id="dest-dropbox">Connect my Dropbox</button>` : "");
  $("#dest-dropbox")?.addEventListener("click", async (e) => { if (await connectDropbox(e.target, "#dest-error")) loadDestinations(); });
}
document.addEventListener("click", async (e) => {
  const add = e.target.closest("[data-add-mirror]");
  const rm = e.target.closest("[data-remove-mirror]");
  if (!add && !rm) return;
  $("#dest-error").hidden = true;
  try {
    if (add) await S.folder.addMirror(add.dataset.addMirror || undefined);
    else await S.folder.removeMirror(rm.dataset.removeMirror);
  } catch (ex) {
    $("#dest-error").textContent = ex.message;
    $("#dest-error").hidden = false;
  }
  loadDestinations();
});

// ---------------------------------------------------------------- Record It: the home page

export async function renderHome() {
  const f = state.me.fellow || {};
  const all = state.me.interviews || [];
  const filed = all.filter((iv) => iv.status === "sealed");
  const dest = await destinations();
  const sides = sidesCount();
  const sideLen = sideSeconds() >= 90 ? `${Math.round(sideSeconds() / 60)} minutes` : `${sideSeconds()} seconds`;
  const format = sides > 1 ? `Like a cassette: ${sides === 2 ? "two" : sides} sides of ${sideLen}. You press Record, and Pause if you need to.` : "";
  const next = all.find((iv) => iv.status !== "sealed" && iv.accession_type !== "private_addendum") || null;
  const gate = dest.ready ? "" : `<p class="dest-gate">First, finish your <button class="quiet" data-go="destinations">Recording destination</button> (${dest.count} of ${dest.need} places${dest.liaison?.shared_at ? "" : ", and your Family Liaison"}).</p>`;
  let card;
  if (next) {
    const d = next.scheduled_at ? new Date(next.scheduled_at) : null;
    card = `
      <section class="feature">
        <div class="feature-text">
          ${d ? `<div class="cal" aria-hidden="true"><span class="m">${esc(d.toLocaleDateString(undefined, { month: "short" }))}</span><span class="d">${d.getDate()}</span><span class="w">${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</span></div>` : ""}
          <div>
            <p class="label">${esc(recordingWords(next))}</p>
            <p class="when">${d ? `${esc(dayWord(d))} at ${esc(longTime(next.scheduled_at))}` : "Whenever you're ready"}</p>
            <p class="with">with ${esc(next.historian?.name || "your Legacy Scholar")}. You will hear each other. ${esc(format)}</p>
            <button class="primary" data-join="${next.id}" ${dest.ready ? "" : "disabled"}>Join</button>
            ${gate}
          </div>
        </div>
      </section>`;
  } else {
    card = `
      <section class="feature">
        <div class="feature-text"><div>
          <p class="label">Your next recording</p>
          <p class="when">Not scheduled yet</p>
          <p class="with">Your Legacy Scholar will call you to pick a day.</p>
        </div></div>
      </section>`;
  }
  // Recording on your own: private addenda, as many as the Legacy Scholar has allowed.
  const add = f.addenda || { allocated: 0, used: 0 };
  const left = Math.max(0, (add.allocated || 0) - (add.used || 0));
  const solo = add.allocated
    ? `<section class="feature solo-card"><div class="feature-text"><div>
        <p class="label">Record on your own</p>
        <p class="with">A private addendum: just you, in your own time. ${left ? "" : "None left; ask your Legacy Scholar if you'd like more."}</p>
        ${left ? `<button data-solo ${dest.ready ? "" : "disabled"}>Record on your own (${left} left)</button>${next ? "" : gate}` : ""}
      </div></div></section>` : "";
  // The archive door: every recording, as a stack of cassettes. No playback here.
  const spines = filed.map((iv) => {
    const when = iv.recorded_at || iv.scheduled_at;
    const unfinished = iv.ended_reason === "paused_too_long";
    const lsp = iv.lsp_status === "confirmed" ? `<span class="lsp">✓ checked</span>` : "";
    return `<li class="tape-spine${unfinished ? " unfinished" : ""}"><span class="what">${esc(recordingWords(iv))}${unfinished ? " · unfinished" : ""}</span>${lsp}<span class="when">${when ? esc(new Date(when).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })) : ""}</span></li>`;
  }).join("");
  const door = `<section class="archive-door">
      <h2>Your archive</h2>
      <p class="small">${filed.length ? `${filed.length} recording${filed.length === 1 ? "" : "s"}, kept in ${dest.count} place${dest.count === 1 ? "" : "s"}. Held by you alone.` : "Your recordings will be kept here, in every place on your Recording destination."}</p>
      ${filed.length ? `<ol class="tape-stack">${spines}</ol><button class="quiet" data-reveal-vault>Show me the folder</button>` : ""}
    </section>`;

  let note = "";
  const pending = (await S.outbox.status().catch(() => [])).filter((i) => i.kind === "upload").length;
  if (pending) note = `<p class="small">Still copying to your Dropbox. It will finish on its own when the internet is on.</p>`;
  const check = await S.archive.lastCheck().catch(() => null);
  if (check && !check.ok) note = `<p class="problem">A file in your archive has changed since it was saved. Please call your Legacy Scholar; they can help you put it right from another copy.</p>` + note;
  for (const p of dest.places) if (p.warn) note += `<p class="small">${esc(p.label)}: ${esc(p.warn)}</p>`;
  $("#home-card").innerHTML = card + note + solo + door;
  // Quietly, in the background: the vendor's folder and the LSP's word.
  sendWaitingOrders();
  fileConfirmations();
}

// ---------------------------------------------------------------- Press Further: information only

export async function loadFurther() {
  show("further");
  const partners = state.me?.partners || [];
  $("#further-list").innerHTML = partners.length
    ? partners.map((p) => `<article class="partner"><h3>${esc(p.makes)}</h3><p>${esc(p.blurb || "")}</p>${p.name ? `<p class="small">Made by ${esc(p.name)}</p>` : ""}</article>`).join("")
    : `<p class="big">Your Legacy Scholar can tell you about these.</p>`;
  $("#further-note").textContent = "Each is made from a recording's record-ready copy. Your archive itself is never sent anywhere.";
}

// ---------------------------------------------------------------- in the background

// The Legacy Scholar placed an order on the website: the app makes the vendor's folder
// from the record-ready files and shares it. No button for the Speaker to press.
let ordersRunning = false;
async function sendWaitingOrders() {
  if (ordersRunning || !on("producer_orders")) return;
  ordersRunning = true;
  try {
    for (const o of state.me.orders || []) {
      if (o.status !== "ordered") continue;
      try {
        const r = await S.order.send({ id: o.id, format: o.format, type: o.accession_type, number: o.number, episode: o.episode, copies: o.copies, producer: o.producer?.name }, state.me.fellow?.season?.key);
        await S.api("POST", `/api/v1/orders/${o.id}/files`, { share_url: r.url, folder: r.folder, files: r.files });
        o.status = "files_sent";
      } catch (ex) {
        console.warn(`Order ${o.id} not sent yet`, ex);
        S.api("POST", `/api/v1/orders/${o.id}/problem`, { error: String(ex.message || ex) }).catch(() => {});
      }
    }
  } finally {
    ordersRunning = false;
  }
}

// The Licensed Sound Professional has looked at a recording's audio report: their word
// goes into the archive beside it (a new version), then the website is told.
async function fileConfirmations() {
  for (const iv of state.me.interviews || []) {
    if (!iv.lsp_status || iv.lsp_status === "waiting" || iv.lsp_filed) continue;
    try {
      await S.lsp.file({ seasonKey: state.me.fellow?.season?.key, ...recordingArgs(iv), startedAt: iv.recorded_at, confirmation: { status: iv.lsp_status, note: iv.lsp_note || null, lsp: iv.lsp || null, at: iv.lsp_confirmed_at } });
      await S.api("POST", `/api/v1/interviews/${iv.id}/lsp_filed`);
      iv.lsp_filed = true;
    } catch (ex) {
      console.warn("LSP confirmation not filed yet", ex);
    }
  }
}

// ---------------------------------------------------------------- the room: beeps

// Short beeps in the Speaker's headphones: once a minute before the end of a side, then
// each of the last ten seconds. (With headphones on, they aren't in the recording.)
let beepCtx = null;
export function beep(freq = 880, ms = 140, gain = 0.12) {
  try {
    beepCtx ||= new AudioContext();
    const o = beepCtx.createOscillator();
    const g = beepCtx.createGain();
    o.frequency.value = freq;
    g.gain.value = gain;
    o.connect(g).connect(beepCtx.destination);
    const t = beepCtx.currentTime;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
    o.start(t);
    o.stop(t + ms / 1000 + 0.02);
  } catch {}
}
// Called every tick with the seconds left on the side; beeps once per mark.
export function beepFor(room, left) {
  const marks = [60, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
  room.beeped ||= new Set();
  for (const m of marks) {
    if (left <= m && left > m - 1 && !room.beeped.has(`${room.side}:${m}`)) {
      room.beeped.add(`${room.side}:${m}`);
      beep(m === 60 ? 660 : m <= 3 ? 1040 : 880, m === 60 ? 380 : 140);
    }
  }
}

// What the archive looks like, for the File Away screen: the folders and files of this
// recording as they're filed, scrolling by like a card catalogue.
export function archiveText({ seasonKey, label, date, sides = 2, solo = false }) {
  const day = date || new Date().toISOString().slice(0, 10);
  const base = `${seasonKey}_${label}`;
  const lines = [
    "sondage-archive/",
    `  ${seasonKey}/`,
    "    inventory.json  (every file, with its SHA-512)",
    "    v…/content/",
    "      00-about-this-archive/about-this-archive.txt",
    `      03-sittings/${label}/`,
  ];
  for (let i = 1; i <= sides; i++) {
    const l = String.fromCharCode(96 + i);
    lines.push(`        raw/${base}_archival-side-${l}_${day}.wav`);
    lines.push(`             ${solo ? "your voice" : "your voice on the left, your Scholar's on the right"}, exactly as recorded`);
    lines.push(`        ${base}_record-ready-side-${l}_${day}.wav`);
    lines.push("             both voices in the middle, 44.1 kHz, for records and tapes");
  }
  lines.push(`        ${base}_sitting-record_${day}.json`, "             when it began and ended, and what each file is");
  lines.push(`        ${base}_premis_${day}.xml`, "             the preservation record: who, what, when, and every check");
  return lines.join("\n");
}
