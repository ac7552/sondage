// Sondage desktop — the window. Written for people who find technology hard:
// one step per screen, plain words, big buttons. Everything sensitive (keys, files,
// sealing) happens in the main process.

import { createConsumer } from "../../node_modules/@rails/actioncable/app/assets/javascripts/actioncable.esm.js";
import { openRawMicrophone, describeAudioTrack, processingProblems, RawAudioRecorder, LocalVideoRecorder } from "../shared/recorder.js";
import { ChunkSender, ChunkReceiver, wire, sendControl } from "../shared/transfer.js";
import { InterviewCall } from "../shared/call.js";
import { sha256Hex } from "../shared/chain.js";
import { mountTimeline } from "../shared/timeline.js";
import { Cassette, deckTextures } from "./cassette.js";
import { Cassette3D } from "./cassette3d.js";
import { SaveScene } from "./save-scene.js";
import * as R from "./resounder.js";

const S = window.sondage;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const first = (name) => String(name || "").trim().split(/\s+/)[0] || "";
// "Dr. Samuel Reyes" -> "Dr. Reyes"; "Ana Ruiz" -> "Ana"
const callName = (name) => {
  const w = String(name || "").trim().split(/\s+/);
  return /^(Dr|Mr|Mrs|Ms|Prof)\.?$/i.test(w[0] || "") && w.length > 1 ? `${w[0]} ${w[w.length - 1]}` : w[0] || "";
};
const initials = (name) => String(name || "").replace(/^(Dr|Mr|Mrs|Ms|Prof)\.?\s+/i, "").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const longDate = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
const longTime = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const state = { config: null, me: null, keys: null, setup: null, room: null };

// Which features are switched on (web/app/models/feature.rb). An older server that
// doesn't say is treated as having everything on. "First version" means Stephen's
// Sondage Resounder: connect, hold a Sitting, deliver it. Nothing else.
const on = (name) => !Array.isArray(state.me?.features) || state.me.features.includes(name);
const firstVersion = () => !on("sealed_capsules");
const pad2 = (n) => String(n || 1).padStart(2, "0");
function applyFeatures() {
  $$("#nav [data-resounder]").forEach((b) => (b.hidden = !firstVersion()));
  if (firstVersion()) $('#nav [data-go="vault"]').hidden = true;
  $('#nav [data-go="story"]').hidden = !on("timeline");
  $('#nav [data-go="journal"]').hidden = !on("journal");
  if (!firstVersion()) $('#nav [data-go="vault"]').hidden = !on("recordings_vault");
}

// ---------------------------------------------------------------- navigation

function show(name) {
  $$(".view").forEach((v) => (v.hidden = v.id !== `view-${name}`));
  document.body.dataset.view = name;
  // The current page is shown in [ brackets ] in the top bar.
  const section = { listen: "vault" }[name] || name;
  $$("#nav [data-go]").forEach((b) => b.classList.toggle("active", b.dataset.go === section || (section === "heir" && b.dataset.go === "home")));
  $("#nav").hidden = !["home", "vault", "settings", "listen", "story", "journal", "historians", "heir", "destinations", "further"].includes(name);
  window.scrollTo(0, 0);
  const h = $(`#view-${name} h1`);
  if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
}
document.addEventListener("click", (e) => {
  const go = e.target.closest("[data-go]");
  if (!go) return;
  stopListening();
  stopVoice();
  ({ home: loadHome, vault: loadVault, settings: loadSettings, story: loadStory, journal: loadJournal, historians: loadHistorians, destinations: R.loadDestinations, further: R.loadFurther })[go.dataset.go]?.();
});

// The Sondage name in the corner always leads home, asking first if that would stop something.
$("#brand-home").addEventListener("click", async () => {
  if ((!state.me && state.config?.user?.role !== "heir") || !$("#view-signin").hidden || !$("#view-setup").hidden || !$("#view-restore").hidden) return;
  const room = state.room;
  if (room?.sealing) {
    if (!confirm("Your recording is still being saved.\n\nGo home anyway? Nothing is lost. You can finish saving later by starting the interview again.")) return;
  } else if (room?.recording) {
    if (!confirm("Your interview is being recorded. Leave anyway?\n\nWhat you said so far stays saved on this computer.")) return;
    await stopOwnRecorders();
  }
  if (room) teardownRoom();
  stopListening();
  loadHome();
});

async function boot() {
  R.init({ $, $$, esc, S, state, show, on, pad2, dayWord, longTime, sideSeconds, sidesCount, connectDropbox });
  state.config = await S.config.get();
  document.body.dataset.role = state.config.user?.role || "";
  $('#nav [data-go="vault"]').textContent = state.config.user?.role === "heir" ? "Recordings" : "My recordings";
  if (!state.config.signedIn) {
    $("#server-url").value = state.config.serverUrl;
    return show("signin");
  }
  if (state.config.user?.role === "heir") return loadHeirHome();
  state.keys = await S.keys.status();
  const me = (state.me = await S.api("GET", "/api/v1/me").catch(() => null));
  applyFeatures();
  if (on("safety_copies")) {
    const registered = me?.fellow?.signing_public_key;
    if (!state.keys.hasKeys) return registered ? startRestore() : startSetup();
    // Setup was interrupted before the helpers were saved.
    if (me?.fellow && (!registered || (registered === state.keys.signingPublicKey && !me.fellow.safety_contacts?.length))) return startSetup();
  }
  if (me?.storage) await S.storage.setAppKey(me.storage.dropbox_app_key || null);
  S.outbox.flush().catch(() => {}); // anything left from last time (offline, asleep)
  if (firstVersion() && me?.fellow) {
    // Once, on a new computer: where Sittings are kept. Best is a folder Google Drive
    // (or Dropbox) already keeps in step with the cloud.
    const st = await S.storage.status();
    const folder = await S.folder.status();
    const choice = folder.options.length > 0 || st.available;
    if (choice && !folder.chosen && !folder.synced && !st.connected && !state.config.storageSkipped) return showStorageSetup();
  }
  await loadHome();
}

// ---------------------------------------------------------------- sign in
//
// A Speaker signs in once, with the setup code their Legacy Scholar gives them (on a
// card, or read out on the phone). Nothing to remember afterwards. Helpers and staff
// use their email and password under "For helpers".

$("#pair-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#pair-error");
  err.hidden = true;
  try {
    await S.auth.pair({ serverUrl: $("#server-url").value, code: e.target.code.value });
    e.target.code.value = "";
    await boot();
  } catch (ex) {
    err.textContent = /fetch failed|ECONNREFUSED|ENOTFOUND/.test(ex.message) ? "We can't reach Sondage right now. Check that the internet is on, then try again." : ex.message;
    err.hidden = false;
  }
});

$("#signin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const err = $("#signin-error");
  err.hidden = true;
  try {
    await S.auth.signIn({ serverUrl: $("#server-url").value || undefined, email: f.email.value, password: f.password.value });
    f.password.value = "";
    await boot();
  } catch (ex) {
    err.textContent = /fetch failed|ECONNREFUSED|ENOTFOUND/.test(ex.message) ? "We can't reach Sondage right now. Check that the internet is on, then try again." : ex.message;
    err.hidden = false;
  }
});

// ---------------------------------------------------------------- setup: keep recordings safe

const SETUP_STEPS = { you: 1, helper1: 2, helper2: 3, send: 4, done: 5 };

function setupStep(name) {
  show("setup");
  $$("#view-setup .step").forEach((s) => (s.hidden = s.dataset.step !== name));
  $("#setup-count").textContent = SETUP_STEPS[name] ? `Step ${SETUP_STEPS[name]} of 5` : "";
  const h = $(`#view-setup .step[data-step="${name}"] h1`);
  if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  $(`#view-setup .step[data-step="${name}"] input`)?.focus();
}

function startSetup() {
  state.setup = { email: state.config.user?.email || "", helpers: [] };
  setupStep("intro");
}

$('#view-setup .step[data-step="intro"] [data-next]').addEventListener("click", () => {
  $("#you-email").textContent = state.setup.email;
  $("#you-edit").hidden = true;
  setupStep("you");
});
$("#you-change").addEventListener("click", () => {
  $("#you-edit").hidden = false;
  $("#you-email-input").value = state.setup.email;
  $("#you-email-input").focus();
});
$('#view-setup .step[data-step="you"] [data-next]').addEventListener("click", () => {
  if (!$("#you-edit").hidden && $("#you-email-input").value.trim()) state.setup.email = $("#you-email-input").value.trim();
  setupStep("helper1");
});

$$("#view-setup form[data-helper]").forEach((form) =>
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const n = +form.dataset.helper;
    const problem = $(".problem", form);
    problem.hidden = true;
    const helper = { name: form.name.value.trim(), email: form.email.value.trim() };
    const used = [state.setup.email, ...state.setup.helpers.slice(0, n - 1).map((h) => h.email)].map((x) => x.toLowerCase());
    if (used.includes(helper.email.toLowerCase())) {
      problem.textContent = "That email is already used. Please type a different person's email.";
      problem.hidden = false;
      return;
    }
    state.setup.helpers[n - 1] = helper;
    if (n === 1) {
      $(".helper1-name").textContent = helper.name;
      return setupStep("helper2");
    }
    // Both helpers chosen: make the safety copies and tell Sondage who holds them.
    const btn = $('button[type="submit"]', form);
    btn.disabled = true;
    btn.textContent = "One moment…";
    try {
      if (!(await S.keys.status()).hasKeys) await S.keys.create();
      await S.keys.register([
        { name: state.config.user?.name || "Me", email: state.setup.email, role: "self" },
        { ...state.setup.helpers[0], role: "family" },
        { ...state.setup.helpers[1], role: "family" },
      ]);
      state.keys = await S.keys.status();
      startSending([1, 2, 0]);
    } catch (ex) {
      problem.textContent = ex.message;
      problem.hidden = false;
    }
    btn.disabled = false;
    btn.textContent = "Next";
  })
);

// Each safety email is opened in the person's own email app, one at a time.
async function startSending(order) {
  const contacts = await S.keys.contacts();
  state.sending = { order, at: 0, contacts };
  showSend();
}
function showSend() {
  const { order, at, contacts } = state.sending;
  const c = contacts[order[at]];
  const who = c.role === "self" ? "yourself" : first(c.name);
  $("#send-title").textContent = c.role === "self" ? `Last one: an email to yourself` : `Now we will email ${first(c.name)}`;
  $("#send-open").textContent = c.role === "self" ? "Open the email to myself" : `Open the email to ${first(c.name)}`;
  $("#send-check").hidden = true;
  $("#setup-count").textContent = `Step 4 of 5 · Email ${at + 1} of ${order.length}`;
  setupStep("send");
  $("#setup-count").textContent = `Step 4 of 5 · Email ${at + 1} of ${order.length}`;
  void who;
}
async function openMail() {
  const { order, at } = state.sending;
  await S.keys.mail(order[at], state.config.user?.name || "");
  $("#send-check").hidden = false;
}
$("#send-open").addEventListener("click", openMail);
$("#send-again").addEventListener("click", openMail);
$("#send-yes").addEventListener("click", () => {
  state.sending.at += 1;
  if (state.sending.at < state.sending.order.length) return showSend();
  const helpers = state.sending.contacts.filter((c) => c.role === "family").map((c) => first(c.name));
  $("#done-names").textContent = `${helpers.join(" and ")}`;
  setupStep("done");
});
$("#setup-finish").addEventListener("click", () => loadHome());

// ---------------------------------------------------------------- new computer: get recordings back

async function startRestore() {
  show("restore");
  $("#restore-error").hidden = true;
  const st = await S.recovery.status().catch(() => null);
  if (st && st.status === "pending") return watchRecovery(st);
  $("#restore-start").hidden = false;
  $("#restore-progress").hidden = true;
}

$("#restore-ask").addEventListener("click", async () => {
  const b = $("#restore-ask");
  b.disabled = true;
  try {
    await S.recovery.start();
    watchRecovery(await S.recovery.status());
  } catch (ex) {
    $("#restore-progress").hidden = false;
    $("#restore-error").textContent = ex.message;
    $("#restore-error").hidden = false;
  }
  b.disabled = false;
});

function renderRecovery(st) {
  const row = (cls, mark, who, sub) => `<li class="${cls}"><span class="mark">${mark}</span><span>${who}<span class="sub">${sub}</span></span></li>`;
  const rows = st.contacts.map((c) => {
    const who = c.role === "self" ? "You" : esc(c.name);
    if (c.blocked) return row("stopped", "!", who, "Said this wasn't you");
    return c.approved ? row("done", "✓", who, "Clicked the button") : row("", "…", who, c.role === "self" ? "Check your email and click the button" : "Waiting for them to click the button");
  });
  rows.push(st.sondage.released ? row("done", "✓", "Sondage", "Checked it's you") : row("", "…", "Sondage", "Will call you to check it's you"));
  $("#restore-list").innerHTML = rows.join("");
  // Sondage's copy is always needed, plus one person's. Nothing arrives before Sondage calls.
  const clicked = st.contacts.filter((c) => c.approved).length;
  const people = clicked === 1 ? "1 person has clicked." : `${clicked} people have clicked.`;
  $("#restore-lede").textContent = st.sondage.released
    ? clicked === 0 ? "Sondage has checked it's you. Waiting for one person to click the button." : "Almost there…"
    : clicked === 0 ? "We sent the emails. Waiting for someone to click the button, and for Sondage to call you." : `${people} Sondage will call you to check it's really you, then your recordings come back.`;
}

async function watchRecovery(st) {
  $("#restore-start").hidden = true;
  $("#restore-progress").hidden = false;
  clearTimeout(state.recoveryTimer);
  const tick = async () => {
    try {
      st = await S.recovery.status();
    } catch {
      $("#restore-note").textContent = "We can't reach Sondage right now. Trying again…";
      state.recoveryTimer = setTimeout(tick, 8000);
      return;
    }
    if (!st) return startRestore();
    if (st.done) {
      $("#restore-list").innerHTML = "";
      $("#restore-lede").textContent = "Your recordings are back on this computer!";
      $("#restore-note").textContent = "";
      state.keys = await S.keys.status();
      setTimeout(loadHome, 2000);
      return;
    }
    if (st.status && st.status !== "pending") {
      $("#restore-error").textContent = st.status === "blocked" ? "Someone said this request wasn't you, so we stopped it. Sondage will call you." : "This request was closed. You can send the emails again.";
      $("#restore-error").hidden = false;
      $("#restore-start").hidden = false;
      return;
    }
    renderRecovery(st);
    if (st.problem) {
      $("#restore-error").textContent = st.problem;
      $("#restore-error").hidden = false;
    }
    state.recoveryTimer = setTimeout(tick, 4000);
  };
  renderRecovery(st);
  state.recoveryTimer = setTimeout(tick, 1500);
}

// For a helper sitting with them: paste two safety links or codes.
$("#restore-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pick = (v) => (v.includes("#") ? v.split("#").pop() : v).trim();
  try {
    const me = await S.api("GET", "/api/v1/me").catch(() => null);
    await S.keys.restore([pick(e.target.s1.value), pick(e.target.s2.value)], me?.fellow?.signing_public_key || null);
    await S.recovery.cancel();
    await boot();
  } catch (ex) {
    $("#manual-error").textContent = ex.message;
    $("#manual-error").hidden = false;
  }
});

// ---------------------------------------------------------------- home

async function loadHome() {
  if (state.config?.user?.role === "heir") return loadHeirHome();
  show("home");
  try {
    state.me = await S.api("GET", "/api/v1/me");
  } catch (ex) {
    $("#home-card").innerHTML = `<p class="problem">We can't reach Sondage right now. Check that the internet is on.</p>`;
    return;
  }
  applyFeatures();
  if (on("safety_copies") && state.me.fellow?.signing_public_key && state.me.fellow.signing_public_key !== state.keys.signingPublicKey) {
    $("#home-card").innerHTML = `<p class="problem">Please call your Sondage helper before your interview. (This computer has a different lock from your account.)</p>`;
    return;
  }
  $("#home-greeting").textContent = `Hello, ${first(state.me.fellow?.name || state.me.user.name)}.`;
  $("#home-today").textContent = "Today · " + new Date().toLocaleDateString(undefined, { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
  const f = state.me.fellow || {};
  const next = (state.me.interviews || []).find((iv) => iv.status !== "sealed");
  const done = (state.me.interviews || []).filter((iv) => iv.status === "sealed");
  const historian = callName(f.historian || next?.historian?.name) || "your historian";
  if (firstVersion()) {
    await R.renderHome();
    return removeFinishedLinks();
  }

  // The main thing to do now, with a photograph beside it.
  let feature;
  if (next) {
    const d = next.scheduled_at ? new Date(next.scheduled_at) : null;
    feature = `
      <section class="feature">
        <div class="feature-text">
          ${d ? `<div class="cal" aria-hidden="true"><span class="m">${esc(d.toLocaleDateString(undefined, { month: "short" }))}</span><span class="d">${d.getDate()}</span><span class="w">${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</span></div>` : ""}
          <div>
            <p class="label">Your interview${next.parts > 1 ? `, part ${next.part} of ${next.parts}` : ""}</p>
            <p class="when">${d ? `${esc(dayWord(d))} at ${esc(longTime(next.scheduled_at))}` : "Soon"}</p>
            <p class="with">with ${esc(next.historian?.name || "your interviewer")}. ${next.media_type === "video" ? "You will see and hear each other." : "You will hear each other. No camera."}</p>
            <button class="primary" data-join="${next.id}">Start my interview</button>
            ${done.length ? `<p class="small saved-note">✓ ${done.length === 1 ? "Part 1 is" : `${done.length} parts are`} saved on this computer.</p>` : ""}
          </div>
        </div>
        <div class="feature-photo" style="background-image: url(photos/microphone.jpg)"></div>
      </section>`;
  } else if (done.length) {
    feature = `
      <section class="feature">
        <div class="feature-text"><div>
          <p class="label">Your interview</p>
          <p class="when">${done.length > 1 ? `All ${done.length} parts are saved.` : "It is saved."}</p>
          <p class="with">Locked so only you can open it. If you'd like to record more, Sondage can set up another part.</p>
          <button class="primary" data-go="vault">Listen to my recording${done.length > 1 ? "s" : ""}</button>
        </div></div>
        <div class="feature-photo" style="background-image: url(photos/microphone.jpg)"></div>
      </section>`;
  } else if (!f.historian) {
    feature = `
      <section class="feature">
        <div class="feature-text"><div>
          <p class="label">First step</p>
          <p class="when">Choose your historian</p>
          <p class="with">The person who will talk with you about your life, and record it.</p>
          <button class="primary" data-go="historians">Choose my historian</button>
        </div></div>
        <div class="feature-photo" style="background-image: url(photos/fellow-in-session.jpg)"></div>
      </section>`;
  } else {
    feature = `
      <section class="feature">
        <div class="feature-text"><div>
          <p class="label">Your interview</p>
          <p class="when">Not set up yet</p>
          <p class="with">${esc(historian)} and Sondage will call you to pick a day.</p>
        </div></div>
        <div class="feature-photo" style="background-image: url(photos/microphone.jpg)"></div>
      </section>`;
  }

  const prompt = f.next_journal_prompt;
  const waiting = f.journal_prompts_waiting || 0;
  // The newest page, so the notebook on the home screen shows what's in it.
  const last = f.last_journal_entry;
  const lastPage = last && (last.body || last.voice)
    ? `<div class="mini-last">
         <p class="mini-date">Your last page · ${esc(longDate(last.written_on + "T12:00:00"))}</p>
         ${last.body ? `<p class="mini-words">${markedToHtml(last.body)}</p>` : `<p class="mini-words">A voice note.</p>`}
       </div>` : "";
  const tiles = `
    <div class="home-tiles">
      <article class="home-tile">
        <div class="home-tile-photo" style="background-image: url(photos/family-outdoors.jpg)"></div>
        <div class="home-tile-body">
          <p class="label">My life story</p>
          <h3>Your photos, songs and memories, in order.</h3>
          <button data-go="story">Open my life story</button>
        </div>
      </article>
      <article class="home-tile notebook-mini">
        <div class="home-tile-body">
          <p class="label">My journal</p>
          ${prompt
            ? `<p class="mini-question">“${esc(prompt.text)}”</p><p class="small">From ${esc(callName(prompt.from))}</p>`
            : `<h3>Write down a memory whenever it comes to you.</h3>`}
          ${lastPage}
          <button ${prompt ? 'class="primary"' : ""} data-go="journal">Open my journal</button>
        </div>
      </article>
    </div>`;
  const chooseLater = next && !f.historian
    ? `<article class="home-strip"><p><strong>Your historian.</strong> Choose the person you'd like to talk with.</p><button data-go="historians">Choose my historian</button></article>` : "";
  $("#home-card").innerHTML = feature + tiles + chooseLater;
}

// ---------------------------------------------------------------- a record, cassette, thumb drive or transcript

const FORMAT_WORDS = { vinyl: "vinyl record", cassette: "cassette", thumb_drive: "thumb drive", bound_transcript: "bound transcript" };
function orderCards() {
  if (!on("producer_orders")) return "";
  return (state.me.orders || []).map((o) => {
    const what = FORMAT_WORDS[o.format] || o.format;
    const who = o.producer?.name || "the producer";
    const copies = o.copies > 1 ? `${o.copies} copies` : "One copy";
    let line, button = "";
    if (o.status === "ordered") {
      line = `${copies} of Sitting ${pad2(o.sitting)}, made by ${esc(who)}. When you're ready, send them your recording.`;
      button = `<button class="primary" data-order-send="${o.id}">Send it to ${esc(who)}</button>`;
    } else if (o.status === "files_sent") line = `Sent to ${esc(who)}. They will let Sondage know when it has arrived.`;
    else if (o.status === "received") line = `${esc(who)} has your recording and is making it. The sharing link has been taken down.`;
    else if (o.status === "made") line = `${esc(who)} has made it. It will be posted soon.`;
    else line = "It's in the post.";
    return `<section class="feature order-card"><div class="feature-text"><div>
      <p class="label">Your ${esc(what)}</p>
      <p class="with">${line}</p>${button}</div></div></section>`;
  }).join("");
}

// Once the producer has the files, take the link down (Sondage asks for it in /me).
async function removeFinishedLinks() {
  for (const o of state.me.orders || []) {
    if (!o.remove_link) continue;
    try {
      await S.order.unshare(o.id, o.share_url);
      await S.api("POST", `/api/v1/orders/${o.id}/link_removed`);
    } catch (ex) {
      console.warn("Couldn't remove the sharing link yet", ex);
    }
  }
}

function orderSteps(who) {
  return [
    ["make", "Making a copy ready for the record", "Both voices in the middle, at a good level. Your own recording stays as it is."],
    ["upload", "Putting the copy in your Dropbox", ""],
    ["share", `Sharing it with ${who} only`, ""],
    ["tell", "Telling Sondage it has been sent", ""],
  ];
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-order-send]");
  if (b) sendOrder(Number(b.dataset.orderSend));
});
let orderSending = null;
S.order.onProgress((m) => {
  if (!orderSending) return;
  // Progress can arrive after a step has finished: never move a step backwards.
  const fwd = (id, status, say) => { if ($(`#seal-steps li[data-step="${id}"]`)?.className !== "done") step(id, status, say); };
  if (m.step === "make" && m.of) fwd("make", "active", `Side ${String.fromCharCode(65 + m.index)} of ${m.of === 2 ? "two" : m.of}…`);
  if (m.step === "upload") {
    fwd("make", "done", "Ready.");
    fwd("upload", "active", m.total ? `${Math.floor((m.done / m.total) * 100)}%` : "");
  }
  if (m.step === "share") {
    fwd("upload", "done", "Arrived, and checked.");
    fwd("share", "active");
  }
});
async function sendOrder(id) {
  const o = (state.me.orders || []).find((x) => x.id === id);
  if (!o || orderSending) return;
  const who = o.producer?.name || "the producer";
  orderSending = o;
  stopSaveScene();
  show("seal");
  $("#seal-title").textContent = `Sending to ${who}…`;
  $("#seal-lede").textContent = "This can take a while. You can leave this window open and do other things.";
  $("#seal-steps").innerHTML = orderSteps(who).map(([sid, label, say]) => `<li data-step="${sid}" data-label="${esc(label)}"><span class="mark"></span><span>${esc(label)}<span class="say">${esc(say)}</span></span></li>`).join("");
  $("#seal-tech").innerHTML = "";
  $("#seal-bar").style.width = "0%";
  for (const x of ["seal-nudge", "seal-error", "seal-home", "seal-stuck"]) $(`#${x}`).hidden = true;
  try {
    step("make", "active");
    const r = await S.order.send({ id: o.id, format: o.format, sitting: o.sitting, copies: o.copies, producer: who }, state.me.fellow?.season?.key);
    step("make", "done", "Ready.", `${r.folder}: ${r.files.map((f) => f.name).join(" · ")}`);
    if (!r.url) {
      // No Dropbox connection here: the copy is ready in its folder for a helper to share.
      $('#seal-steps li[data-step="upload"]')?.remove();
      step("share", "waiting", `The copy is ready in the folder "${r.folder}". Please ask your Sondage helper to share it with ${who}.`);
    } else {
      step("upload", "done", "Arrived, and checked.");
      step("share", "done", `Only people with the link can see it, and only this copy. It will be taken down once ${who} has it.`);
    }
    step("tell", "active");
    await S.api("POST", `/api/v1/orders/${o.id}/files`, { share_url: r.url, folder: r.folder, files: r.files });
    step("tell", "done", "Done.");
    $("#seal-title").textContent = r.url ? `Sent to ${who}.` : "The copy is ready.";
    $("#seal-lede").textContent = r.url ? `They will make your ${FORMAT_WORDS[o.format] || o.format} and post it. Your own recording stays with you.` : "Your Sondage helper will finish sending it.";
    $("#seal-bar").style.width = "100%";
    $("#seal-home").textContent = "Go to my home page";
    $("#seal-home").dataset.go = "home";
    $("#seal-home").hidden = false;
  } catch (ex) {
    const active = $("#seal-steps li.active");
    if (active) active.className = "failed";
    $("#seal-title").textContent = "We need a little help";
    $("#seal-lede").textContent = "Nothing has been sent. Your recording is safe. Please call your Sondage helper.";
    $("#seal-error").textContent = ex.message;
    $("#seal-error").hidden = false;
    $("#seal-stuck").hidden = false;
    console.error(ex);
  } finally {
    orderSending = null;
  }
}
document.addEventListener("click", async (e) => {
  if (!e.target.closest("[data-reveal-vault]")) return;
  const c = await S.config.get();
  S.vault.reveal(c.lastSitting?.master || c.archiveDir);
});

// "Today", "Tomorrow", or the day of the week (for this week), else the date.
function dayWord(d) {
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(d) - start(new Date())) / 864e5);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1 && days < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}
document.addEventListener("click", (e) => {
  const j = e.target.closest("[data-join]");
  if (!j) return;
  const iv = state.me.interviews.find((i) => String(i.id) === j.dataset.join);
  // The first version has no checks before the call: one click, and they're talking.
  on("device_check") ? startCheck(iv) : joinRoom(iv);
});
// Recording on your own (a private addendum): Sondage numbers it, then the same
// recorder, without a call.
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-solo]");
  if (!b) return;
  b.disabled = true;
  try {
    const { interview } = await S.api("POST", "/api/v1/addenda");
    state.me.interviews = [...(state.me.interviews || []), interview];
    joinRoom(interview, { solo: true });
  } catch (ex) {
    b.disabled = false;
    $("#home-card").insertAdjacentHTML("afterbegin", `<p class="problem">${esc(ex.message)}</p>`);
  }
});

// ---------------------------------------------------------------- before the interview

function checkStep(name) {
  show("check");
  $$("#view-check .step").forEach((s) => (s.hidden = s.dataset.check !== name));
  $("#check-count").textContent = name === "headphones" ? "Getting ready · Step 1 of 2" : "Getting ready · Step 2 of 2";
}

function startCheck(iv) {
  state.check = { iv, micId: state.check?.micId || null, camId: state.check?.camId || null };
  $("#mic-help").hidden = true;
  checkStep("headphones");
}
$("[data-check-next]").addEventListener("click", async () => {
  checkStep("mic");
  await openCheckStream();
});

async function openCheckStream() {
  stopCheckStream();
  const iv = state.check.iv;
  const video = iv.media_type === "video";
  $("#mic-question").textContent = video ? "Do you see the green bar move? Can you see yourself?" : "Do you see the green bar move?";
  $("#cam-label").hidden = !video;
  try {
    state.check.stream = await openRawMicrophone(state.check.micId, { video, videoDeviceId: state.check.camId });
  } catch (ex) {
    $("#processing-warning").innerHTML = `<p class="big">We can't use your microphone${video ? " or camera" : ""}.</p><p>Your computer may be asking for permission. Look for a message and click <strong>Allow</strong>. Then click <strong>No, it doesn't</strong> below to try again.</p>`;
    $("#processing-warning").hidden = false;
    return;
  }
  const stream = state.check.stream;
  const track = stream.getAudioTracks()[0];
  state.check.micId = track.getSettings().deviceId;
  if (video && stream.getVideoTracks()[0]) {
    state.check.camId = stream.getVideoTracks()[0].getSettings().deviceId;
    $("#cam-preview").srcObject = stream;
    $("#cam-preview").hidden = false;
  } else $("#cam-preview").hidden = true;

  // Recording must be untouched. Explain plainly if the computer is changing the voice.
  const problems = processingProblems(describeAudioTrack(track));
  const os = state.config.platform;
  $("#processing-warning").hidden = problems.length === 0;
  $("#processing-warning").innerHTML = problems.length
    ? `<p class="big">Your computer is changing the sound of your voice. We need your real voice.</p><p>Please call your Sondage helper to fix this. ${os === "darwin" ? "(On a Mac: Control Centre → Mic Mode → Standard.)" : os === "win32" ? "(On Windows: Sound settings → microphone → turn off Audio enhancements.)" : ""}</p>`
    : "";
  $("#mic-yes").disabled = problems.length > 0;

  const devices = await navigator.mediaDevices.enumerateDevices();
  const opts = (kind, current) => devices.filter((d) => d.kind === kind).map((d) => `<option value="${esc(d.deviceId)}" ${d.deviceId === current ? "selected" : ""}>${esc(d.label || "Device")}</option>`).join("");
  $("#mic-select").innerHTML = opts("audioinput", state.check.micId);
  $("#cam-select").innerHTML = opts("videoinput", state.check.camId);

  const ctx = new AudioContext();
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  ctx.createMediaStreamSource(new MediaStream([track])).connect(an);
  const buf = new Float32Array(an.fftSize);
  const tick = () => {
    if (state.check.ctx !== ctx) return;
    an.getFloatTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
    $("#meter-fill").style.width = `${Math.min(100, Math.sqrt(peak) * 110)}%`;
    requestAnimationFrame(tick);
  };
  state.check.ctx = ctx;
  tick();
}
function stopCheckStream() {
  if (state.check?.ctx) state.check.ctx.close();
  if (state.check) state.check.ctx = null;
  state.check?.stream?.getTracks().forEach((t) => t.stop());
  if (state.check) state.check.stream = null;
}
$("#mic-no").addEventListener("click", () => {
  $("#mic-help").hidden = false;
  openCheckStream();
});
$("#mic-select").addEventListener("change", (e) => { state.check.micId = e.target.value; openCheckStream(); });
$("#cam-select").addEventListener("change", (e) => { state.check.camId = e.target.value; openCheckStream(); });
$("#mic-yes").addEventListener("click", () => {
  stopCheckStream();
  joinRoom(state.check.iv);
});

// ---------------------------------------------------------------- the interview

const fmtClock = (s) => {
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};
const trackLabel = (id) => (id.startsWith("fellow-audio") ? "Your voice" : id.startsWith("fellow-video") ? "Your camera" : id.startsWith("historian-audio") ? "Interviewer's voice" : id.startsWith("historian-video") ? "Interviewer's camera" : id);
const segmentOf = (id) => Number((id.match(/-(\d+)$/) || [0, 1])[1]);

function setStatus(text) {
  $("#room-status").textContent = text;
}

// A circle that grows when someone speaks (shown in voice-only interviews).
function voiceRing(stream, ringEl) {
  try {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(an);
    const buf = new Float32Array(an.fftSize);
    const tick = () => {
      if (ctx.state === "closed") return;
      an.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      ringEl.style.transform = `scale(${1 + Math.min(0.35, Math.sqrt(peak) * 0.6)})`;
      requestAnimationFrame(tick);
    };
    tick();
    return ctx;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the cassette recorder (first version)
//
// A recording is made like a cassette (or an LP): Side A, then Side B, each up to 22
// minutes. Only the Speaker works the recorder: Record to start (nothing starts by
// itself), Pause whenever they need, Record again to carry on with the time that was
// left. There is no Stop: the tape stops by itself at the end of a side, and after the
// last side the recording is filed away. The break between sides is a pause too. A
// pause longer than ten minutes ends the cassette there, kept as an unfinished cassette.

const sideLetter = (n) => String.fromCharCode(64 + (Number(n) || 1));
const sideSeconds = () => Math.round((state.me?.sitting?.side_minutes || state.me?.sitting?.minutes || 60) * 60);
const sidesCount = () => Math.max(1, Number(state.me?.sitting?.sides) || 1);
const mmss = (s) => {
  s = Math.max(0, Math.ceil(s));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

const pauseLimit = () => Number(state.me?.sitting?.pause_limit_seconds) || 600;
// st: "idle" | "recording" | "paused" | "break" | "done". left/total in seconds, for this side.
function renderDeck({ st, side, left, total }) {
  const deck = $("#deck");
  deck.dataset.state = st;
  $("#deck-counter-tag").textContent = sidesCount() > 1 ? `SIDE ${sideLetter(side)} · TIME LEFT` : "TIME LEFT";
  const text = mmss(left);
  if ($("#deck-counter").dataset.text !== text) {
    $("#deck-counter").dataset.text = text;
    $("#deck-counter").innerHTML = [...text].map((ch) => (ch === ":" ? `<span class="c">:</span>` : `<span class="w">${ch}</span>`)).join("");
  }
  // The wound tape moves from the left reel to the right as the side plays.
  const played = total ? Math.min(1, Math.max(0, 1 - left / total)) : 0;
  if (!deck.flipping) {
    $("#cassette-side").textContent = sideLetter(side);
    $("#cassette").setAttribute("aria-label", `A cassette, Side ${sideLetter(side)}`);
    cassette().set({ side: sideLetter(side), played, running: st === "recording" });
  }
  deck.classList.toggle("ending", st === "recording" && left <= 60);
  $(".deck .key.rec").classList.toggle("down", st === "recording");
  $(".deck .key.play").classList.toggle("down", st === "recording");
  $(".deck .key.pause").classList.toggle("down", st === "paused" || st === "break");
  const room = state.room;
  const linked = room?.solo || room?.channel?.readyState === "open";
  $("#key-rec").disabled = !(["idle", "paused", "break"].includes(st) && linked);
  $("#key-pause").disabled = st !== "recording";
}
// Turning the tape over: a quarter turn, the label changes sides, back again.
function flipCassette(toSide) {
  const c = $("#cassette");
  const deck = $("#deck");
  // The 3D cassette turns itself over.
  if (cassette() instanceof Cassette3D) {
    $("#cassette-side").textContent = sideLetter(toSide);
    cassette().set({ side: sideLetter(toSide), played: 0 });
    return;
  }
  deck.flipping = true;
  c.classList.add("flip");
  setTimeout(() => {
    // Turned over: a fresh side, all its tape on the left reel again.
    $("#cassette-side").textContent = sideLetter(toSide);
    cassette().set({ side: sideLetter(toSide), played: 0 });
    c.classList.remove("flip");
    deck.flipping = false;
  }, 560);
}
// The drawn cassette (cassette.js), made once; and the recorder's plastic and metal.
let cassetteView = null;
function cassette() {
  if (!cassetteView) {
    // The real-looking one where the computer can draw in 3D; the flat drawing otherwise.
    try {
      if (Cassette3D.supported()) {
        cassetteView = new Cassette3D($("#cassette"));
        $(".deck-door").classList.add("is-3d");
      }
    } catch (ex) {
      console.warn("3D cassette unavailable, using the flat one", ex);
      cassetteView = null;
    }
    cassetteView ||= new Cassette($("#cassette"));
    try {
      const t = deckTextures();
      for (const [k, v] of Object.entries(t)) $("#deck").style.setProperty(`--${k}`, `url(${v})`);
    } catch {}
  }
  return cassetteView;
}

// The other person's camera, as it arrives over the call, is recorded on this
// computer too (the Scholar's browser sends only their raw voice).
async function startCallVideo() {
  const room = state.room;
  if (!room?.recording || !firstVersion() || !room.video || room.callVideoRec) return;
  const track = room.remoteStream?.getVideoTracks()[0];
  if (!track || track.readyState !== "live") return;
  const id = `call-video-${++room.callVideoCount}`;
  const recorder = new LocalVideoRecorder(room.remoteStream, {
    videoBitsPerSecond: 2_000_000,
    onChunk: async (c) => S.rec.chunk({ sessionId: room.sessionId, trackId: id, index: c.index, bytes: c.bytes }),
  });
  recorder.trackId = id;
  room.callVideoRec = recorder;
  await S.rec.track(room.sessionId, { id, kind: "video", role: "historian", info: { mimeType: recorder.mimeType, side: room.side, source: "call" } });
  recorder.start();
}
async function stopCallVideo() {
  const room = state.room;
  const rec = room?.callVideoRec;
  if (!rec) return;
  room.callVideoRec = null;
  await S.rec.endTrack(room.sessionId, rec.trackId, await rec.stop());
}

// The end of a side: the tape stops by itself. After the last side, the Sitting is saved.
async function endSide() {
  const room = state.room;
  if (!room?.recording || room.endingSide) return;
  room.endingSide = true;
  try {
    await stopOwnRecorders();
    room.resume = null;
    sendControl(room.channel, { t: "side-end", side: room.side });
    if (room.side >= sidesCount()) {
      renderDeck({ st: "done", side: room.side, left: 0, total: sideSeconds() });
      return endAndDeliver();
    }
    room.break = true;
    showBreak();
  } finally {
    room.endingSide = false;
  }
}
function showBreak() {
  showReady();
}

// Not recording, in the room: before the first Record, paused part-way through a side,
// or between sides. The Record key waits for the Speaker.
function showReady() {
  const room = state.room;
  if (!room || room.recording || room.sealing) return;
  if (!room.resume && !room.break && room.side >= sidesCount()) return endAndDeliver(); // every side done (after a restart)
  const st = room.resume ? "paused" : room.break ? "break" : "idle";
  const side = room.resume ? room.resume.side : room.break ? room.side : 1;
  renderDeck({ st, side, left: room.resume ? room.resume.left : st === "break" ? 0 : sideSeconds(), total: sideSeconds() });
  $("#rec-banner").className = "rec-banner";
  $("#rec-banner").textContent = st === "idle" ? "Not recording yet" : st === "break" ? `End of Side ${sideLetter(room.side)}` : "Paused";
  const who = room.solo ? "" : ` You are talking with ${room.iv.historian.name}.`;
  setStatus(st === "idle" ? `Press Record when you're ready.${who}`
    : st === "break" ? `End of Side ${sideLetter(room.side)}. Take a short break, then press Record for Side ${sideLetter(room.side + 1)}.`
    : `Paused, with ${fmtClock(room.resume.left)} left on Side ${sideLetter(room.resume.side)}. Press Record to carry on.`);
  $("#start-rec").textContent = st === "break" ? `Record Side ${sideLetter(room.side + 1)}` : "Record";
  $("#start-rec").hidden = false;
  $("#start-rec").disabled = !(room.solo || room.channel?.readyState === "open");
  $("#pause-rec").hidden = true;
  $("#end-rec").hidden = true;
  // Once the tape has started, the way out is to finish the cassette (or let a pause run out).
  $("#leave-room").hidden = st !== "idle";
  if (st !== "idle") startPauseClock();
  window.onbeforeunload = null;
}

// A pause runs for at most ten minutes; then the cassette ends where it is.
function startPauseClock() {
  const room = state.room;
  clearInterval(room.pauseTimer);
  room.pauseT0 = Date.now();
  const tick = () => {
    if (state.room !== room || room.recording) return clearInterval(room.pauseTimer);
    const left = pauseLimit() - (Date.now() - room.pauseT0) / 1000;
    $("#pause-left").hidden = false;
    $("#pause-left").textContent = left > 0 ? `If you don't press Record within ${fmtClock(left)}, the cassette ends here and is filed as it is.` : "Filing the cassette as it is…";
    if (left <= 0) {
      clearInterval(room.pauseTimer);
      room.endedReason = "paused_too_long";
      endAndDeliver();
    }
  };
  tick();
  room.pauseTimer = setInterval(tick, 500);
}
function stopPauseClock() {
  clearInterval(state.room?.pauseTimer);
  $("#pause-left").hidden = true;
}

async function pauseRecording() {
  const room = state.room;
  if (!room?.recording || room.endingSide || room.pausing) return;
  room.pausing = true;
  try {
    const left = room.sideLeft();
    await stopOwnRecorders();
    room.resume = { side: room.side, left };
    sendControl(room.channel, { t: "pause", side: room.side, remaining: left, limit: pauseLimit() });
    showReady();
  } finally {
    room.pausing = false;
  }
}

async function joinRoom(iv, opts = {}) {
  // The interviewer may have opened their page after this screen loaded: ask again.
  try {
    state.me = await S.api("GET", "/api/v1/me");
    iv = state.me.interviews.find((i) => i.id === iv.id) || iv;
  } catch {}
  if (on("sealed_capsules") && !iv.historian?.signing_public_key) {
    show("home");
    $("#home-card").insertAdjacentHTML("afterbegin", `<p class="problem">Your interviewer isn't ready yet. Please wait a minute and try again, or call your Sondage helper.</p>`);
    return;
  }
  show("room");
  // The first version is audio only (Stephen: no video).
  const video = iv.media_type === "video" && !firstVersion();
  const room = (state.room = {
    iv, video, recording: false, segments: 0, historianTracks: new Map(), sessionId: String(iv.id),
    sender: new ChunkSender({ shouldRetry: (m) => {
      if (m.track !== "manifest") return true;
      state.room?.waiters.signature?.reject(new Error(`${iv.historian.name}'s screen couldn't read the summary: ${m.reason}`));
      return false;
    } }), channel: null, waiters: {}, rings: [],
    // Every chunk of the Fellow's own recording, as it was stored. Sent to the
    // historian live, so their co-signature covers the Fellow's side too.
    witnessed: [],
  });
  $("#stage").classList.toggle("audio-only", !video);
  room.solo = !!opts.solo;
  $(".room").classList.toggle("solo", room.solo);
  $("#stage").dataset.solo = room.solo ? `${R.recordingWords(iv)}. Just you. Press Record when you're ready, and Pause whenever you need to.` : "";
  $("#leave-room").hidden = false;
  $("#pause-rec").hidden = true;
  $("#pause-left").hidden = true;
  room.side = 0; // the side being recorded, or just finished (1 = Side A)
  room.break = false;
  room.sideTimes = [];
  room.callVideoCount = 0;
  $(".room").classList.toggle("deck-on", firstVersion());
  $("#deck").hidden = !firstVersion();
  if (firstVersion()) {
    $("#cassette-hand").textContent = `${R.recordingWords(iv)} · ${first(state.me.user.name)}`;
    $("#cassette").classList.remove("flip");
    $("#deck").flipping = false;
    cassette().set({ label: $("#cassette-hand").textContent, side: "A", played: 0, running: false });
    renderDeck({ st: "idle", side: 1, left: sideSeconds(), total: sideSeconds() });
  }
  $("#remote-name").textContent = iv.historian?.name || "";
  $("#remote-initials").textContent = initials(iv.historian?.name || "");
  $("#local-initials").textContent = initials(state.me.user.name);
  $("#rec-banner").className = "rec-banner";
  $("#rec-banner").textContent = "Not recording yet";
  $("#timer").hidden = true;
  $("#saved-line").hidden = true;
  $("#end-rec").hidden = true;
  $("#start-rec").hidden = true;
  setStatus(room.solo ? "Getting the recorder ready…" : `Waiting for ${iv.historian.name}…`);

  try {
    room.stream = await openRawMicrophone(state.check?.micId, { video, videoDeviceId: state.check?.camId });
  } catch {
    teardownRoom();
    show("home");
    $("#home-card").insertAdjacentHTML("afterbegin", `<p class="problem">We can't use your microphone${video ? " or camera" : ""}. Your computer may be asking for permission: look for a message and click Allow, then press Connect again.</p>`);
    return;
  }
  $("#local-video").srcObject = room.stream;
  // The recording must be the real voice. Without the check screens, say so here if not.
  if (!on("device_check") && processingProblems(describeAudioTrack(room.stream.getAudioTracks()[0])).length) {
    room.voiceWarning = "Your computer is changing the sound of your voice. Please tell Sondage after the Sitting.";
  }
  room.rings.push(voiceRing(room.stream, $("#local-ring")));
  // An earlier try at this interview may already be saved here. Never write over it:
  // each new start becomes a new part (segment) of the same interview.
  const earlier = await S.rec.open(room.sessionId, { title: iv.title });
  room.segments = Math.max(0, ...earlier.filter((t) => t.id.startsWith("historian-") && t.chunks > 0).map((t) => segmentOf(t.id)));
  room.fellowSegments = Math.max(0, ...earlier.filter((t) => t.id.startsWith("fellow-") && t.chunks > 0).map((t) => segmentOf(t.id)));
  room.callVideoCount = Math.max(0, ...earlier.filter((t) => t.id.startsWith("call-video-")).map((t) => segmentOf(t.id)));
  // After a restart part-way through, carry on with the side that was being recorded,
  // with the time that was left on it.
  if (firstVersion()) {
    const mine = earlier.filter((t) => t.role === "fellow" && t.kind === "audio" && t.chunks > 0);
    const lastSide = Math.max(0, ...mine.map((t) => t.side || 1));
    if (lastSide) {
      const left = sideSeconds() - mine.filter((t) => (t.side || 1) === lastSide).reduce((n, t) => n + (t.seconds || 0), 0);
      if (left > 5) room.resume = { side: lastSide, left };
      else {
        room.side = lastSide;
        room.break = lastSide < sidesCount();
      }
    }
  }

  // Recording on your own: no call. The recorder is ready now.
  if (room.solo) {
    renderDeck({ st: "idle", side: 1, left: sideSeconds(), total: sideSeconds() });
    return showReady();
  }

  room.receiver = new ChunkReceiver({
    onChunk: async (c) => {
      await S.rec.chunk({ sessionId: room.sessionId, trackId: c.track, index: c.index, bytes: c.bytes, expectedSha256: c.sha256, sampleStart: c.meta?.sampleStart, sampleCount: c.meta?.sampleCount });
    },
    onControl: (msg) => onHistorianControl(msg),
  });

  const consumer = (room.consumer = createConsumer(await S.cableUrl()));
  room.sub = consumer.subscriptions.create({ channel: "InterviewChannel", interview_id: iv.id }, {
    connected: () => room.call.start(),
    received: (msg) => room.call.handleSignal(msg),
  });
  room.call = new InterviewCall({
    role: "fellow",
    iceServers: iv.ice_servers,
    relayOnly: !!iv.relay_only,
    localStream: room.stream,
    signal: (msg) => room.sub.perform("signal", { payload: msg }),
    onRemoteStream: async (s) => {
      $("#remote-video").srcObject = s; // plays their voice too
      room.rings.push(voiceRing(s, $("#remote-ring")));
      // A new stream after a dropped call: the recording of their camera starts a new part.
      if (room.remoteStream !== s) {
        room.remoteStream = s;
        await stopCallVideo();
        startCallVideo();
      }
    },
    onChannel: (dc) => {
      room.channel = dc;
      wire(dc, { sender: room.sender, receiver: room.receiver });
      // A fresh connection gets every witness message again; the historian ignores repeats
      // and refuses to sign if any of them changed.
      for (const w of room.witnessed) sendControl(dc, w);
      setStatus(room.recording || firstVersion() ? `You are talking with ${room.iv.historian.name}.` : `You are talking with ${room.iv.historian.name}. They will start the recording.`);
      sendControl(dc, { t: "fellow-state", recording: room.recording });
      if (room.recording) sendControl(dc, { t: "recording", on: true, nextSegment: room.segments + 1, side: room.side, remaining: room.sideLeft?.() });
      // First version: nothing records until the Speaker presses Record.
      else if (firstVersion() && !room.stopped && !room.sealing) {
        if (room.break) sendControl(dc, { t: "break", side: room.side });
        else if (room.resume) sendControl(dc, { t: "pause", side: room.resume.side, remaining: room.resume.left, limit: pauseLimit() });
        else sendControl(dc, { t: "ready" });
        showReady();
      }
    },
    onState: (s) => {
      if (s === "connected" && !firstVersion()) setStatus(room.recording ? `You are talking with ${room.iv.historian.name}.` : `You are talking with ${room.iv.historian.name}. They will start the recording.`);
      else if (["disconnected", "failed", "channel-closed"].includes(s)) setStatus("The connection dropped. Reconnecting… Your recording is still safe.");
      else if (s === "left") setStatus(`${room.iv.historian.name} left the call.`);
    },
  });
}

async function onHistorianControl(msg) {
  const room = state.room;
  if (!room) return;
  if (msg.t === "track") {
    await S.rec.track(room.sessionId, { id: msg.id, kind: msg.kind, role: "historian", info: msg.info || {} });
    room.historianTracks.set(msg.id, { ended: false });
    const seg = Number((msg.id.match(/-(\d+)$/) || [0, 1])[1]);
    room.segments = Math.max(room.segments, seg);
    await S.rec.log(room.sessionId, "historian", "recording-started", msg.id);
  } else if (msg.t === "track-end") {
    await S.rec.endTrack(room.sessionId, msg.id, msg.summary || {});
    room.historianTracks.set(msg.id, { ended: true, finalChain: msg.finalChain, chunks: msg.chunks });
    room.waiters.trackEnd?.();
  } else if (msg.t === "signature") {
    room.waiters.signature?.resolve(msg);
  } else if (msg.t === "refuse") {
    room.waiters.signature?.reject(new Error(`${room.iv.historian.name} could not sign: ${msg.reason}.`));
  } else if (msg.t === "sign-shown") {
    room.waiters.signShown?.();
  } else if (msg.t === "historian-state") {
    // Back after a dropped call while the interviewer is still recording: pick it up again.
    // (In the first version this app runs the tape, so it never follows here.)
    if (!firstVersion() && msg.recording && !room.recording && !room.stopped) await startRecording("historian");
  } else if (msg.t === "request-start") {
    // The interviewer starts the recording. (First version: only the Speaker does.)
    if (!firstVersion() && !room.recording && !room.stopped) await startRecording("historian");
  } else if (msg.t === "request-end") {
    if (!firstVersion() && room.recording) endAndSeal();
  }
}

async function startRecording(by) {
  const room = state.room;
  if ((!room?.channel && !room?.solo) || room.recording || room.sealing || room.pausing) return;
  if (firstVersion()) {
    stopPauseClock();
    // The first Record spends the recording's credit (the CLS paid for it when booking).
    if (!room.startedReported) {
      room.startedReported = true;
      S.api("POST", `/api/v1/interviews/${room.iv.id}/started`).catch(() => {});
    }
    const next = room.resume || { side: room.side + 1, left: sideSeconds() };
    if (next.side > sidesCount()) return;
    room.resume = null;
    if (room.side > 0 && next.side !== room.side) flipCassette(next.side);
    room.side = next.side;
    room.break = false;
    room.sideLeft0 = next.left;
  }
  room.recording = true;
  room.fellowSegments += 1;
  const suffix = room.fellowSegments > 1 ? `-${room.fellowSegments}` : "";
  room.audioId = `fellow-audio${suffix}`;
  room.videoId = `fellow-video${suffix}`;
  const track = room.stream.getAudioTracks()[0];
  room.audioRec = new RawAudioRecorder(room.stream, {
    onChunk: async (c) => {
      const trackId = room.audioId;
      const entry = await S.rec.chunk({ sessionId: room.sessionId, trackId, index: c.index, bytes: c.bytes, sampleStart: c.sampleStart, sampleCount: c.sampleCount });
      witness(trackId, entry);
      $("#saved-line").hidden = false;
    },
  });
  await room.audioRec.start();
  const d = describeAudioTrack(track);
  await S.rec.track(room.sessionId, {
    id: room.audioId, kind: "audio", role: "fellow",
    info: { side: firstVersion() ? room.side : undefined, sampleRate: room.audioRec.sampleRate, device: { label: d.label }, processing: { echoCancellation: d.echoCancellation, noiseSuppression: d.noiseSuppression, autoGainControl: d.autoGainControl, voiceIsolation: d.voiceIsolation, deviceSampleRate: d.sampleRate, captureSampleRate: room.audioRec.sampleRate } },
  });
  announceOwnTrack(room.audioId, "audio");
  // Video: the first version keeps it (both cameras, compressed, beside the raw audio);
  // otherwise it's for the live connection, and recorded only if that feature is on.
  if (room.video && (firstVersion() || on("record_video"))) {
    room.videoRec = new LocalVideoRecorder(room.stream, {
      ...(firstVersion() ? { videoBitsPerSecond: 3_000_000 } : {}),
      onChunk: async (c) => {
        const trackId = room.videoId;
        witness(trackId, await S.rec.chunk({ sessionId: room.sessionId, trackId, index: c.index, bytes: c.bytes }));
      },
    });
    await S.rec.track(room.sessionId, { id: room.videoId, kind: "video", role: "fellow", info: { mimeType: room.videoRec.mimeType, side: firstVersion() ? room.side : undefined, source: "camera" } });
    announceOwnTrack(room.videoId, "video");
    room.videoRec.start();
  }
  startCallVideo();
  await S.rec.log(room.sessionId, by, "recording-started", firstVersion() ? `Side ${sideLetter(room.side)}` : undefined);
  if (firstVersion()) {
    room.sideT0 = Date.now();
    const left0 = room.sideLeft0;
    room.sideLeft = () => left0 - (Date.now() - room.sideT0) / 1000;
    room.sideTimes.push({ side: room.side, startedAt: new Date().toISOString() });
  }
  sendControl(room.channel, { t: "recording", on: true, nextSegment: room.segments + 1, side: room.side, remaining: room.sideLeft?.() });
  sendControl(room.channel, { t: "fellow-state", recording: true });
  room.startedAt ||= new Date().toISOString();
  room.t0 ||= Date.now();
  const t0 = room.t0;
  $("#timer").hidden = false;
  if (firstVersion()) {
    // A countdown of the time left on this side; at nought the tape stops by itself.
    const total = sideSeconds();
    const tick = () => {
      const left = room.sideLeft();
      $("#timer").textContent = fmtClock(Math.max(0, left));
      renderDeck({ st: "recording", side: room.side, left, total });
      R.beepFor(room, left);
      if (left <= 0) endSide();
    };
    tick();
    room.timer = setInterval(tick, 250);
  } else {
    room.timer = setInterval(() => ($("#timer").textContent = fmtClock((Date.now() - t0) / 1000)), 500);
  }
  $("#rec-banner").className = "rec-banner on";
  $("#rec-banner").textContent = "Recording";
  const sideWords = firstVersion() && sidesCount() > 1 ? ` Side ${sideLetter(room.side)} is recording.` : "";
  setStatus(room.voiceWarning || (room.solo ? (sideWords.trim() || "Recording.") : `You are talking with ${room.iv.historian.name}.${sideWords}`));
  $("#start-rec").hidden = true;
  if (firstVersion()) {
    // No Stop and no Leave: Pause is the only key while the tape runs.
    $("#end-rec").hidden = true;
    $("#pause-rec").hidden = false;
    $("#leave-room").hidden = true;
  } else {
    $("#end-rec").textContent = "Stop and save";
    $("#end-rec").hidden = false;
  }
  window.onbeforeunload = () => "Your interview is still recording.";
}
$("#start-rec").addEventListener("click", () => startRecording("fellow"));
$("#key-rec").addEventListener("click", () => startRecording("fellow"));
$("#key-pause").addEventListener("click", () => pauseRecording());
$("#pause-rec").addEventListener("click", () => pauseRecording());

// Live witnessing. The historian's page keeps these and checks the Fellow's tracks in
// the manifest against them before co-signing, so the Fellow's side of the recording
// is attested by someone other than the Fellow's own computer.
function announceOwnTrack(id, kind) {
  const room = state.room;
  if (!room) return;
  const msg = { t: "fellow-track", id, kind };
  room.witnessed.push(msg);
  sendControl(room.channel, msg);
}
function witness(trackId, entry) {
  const room = state.room;
  if (!room || !entry) return;
  const msg = { t: "witness", track: trackId, index: entry.index, sha256: entry.sha256, chain: entry.chain };
  room.witnessed.push(msg);
  sendControl(room.channel, msg); // if the call is down, it goes out again on reconnect
}

$("#leave-room").addEventListener("click", async () => {
  const room = state.room;
  if (room?.recording) {
    if (!confirm("Your interview is being recorded. Leave anyway?\n\nWhat you said so far stays saved on this computer.")) return;
    await stopOwnRecorders();
  }
  teardownRoom();
  loadHome();
});

async function stopOwnRecorders() {
  const room = state.room;
  clearInterval(room.timer);
  if (room.audioRec) await S.rec.endTrack(room.sessionId, room.audioId, await room.audioRec.stop());
  if (room.videoRec) await S.rec.endTrack(room.sessionId, room.videoId, await room.videoRec.stop());
  await stopCallVideo();
  const side = room.sideTimes?.[room.sideTimes.length - 1];
  if (side && !side.endedAt) side.endedAt = new Date().toISOString();
  room.recording = false;
  room.audioRec = room.videoRec = null;
  window.onbeforeunload = null;
}

function teardownRoom() {
  const room = state.room;
  if (!room) return;
  clearInterval(room.pauseTimer);
  clearInterval(room.timer);
  try { room.call?.close(); } catch {}
  try { room.sub?.unsubscribe(); room.consumer?.disconnect(); } catch {}
  room.rings.forEach((c) => c?.close?.());
  room.stream?.getTracks().forEach((t) => t.stop());
  state.room = null;
}

// ---------------------------------------------------------------- saving (sealing)

// Plain steps for the Fellow. Technical details go in "Details for helpers".
function sealSteps(name) {
  const who = callName(name) || "Your interviewer";
  return [
    ["stop", "Stopping the recording", ""],
    ["collect", `Getting ${who}'s side of the recording`, `${who}'s computer is sending the last pieces.`],
    ["manifest", "Making a list of everything that was recorded", ""],
    ["historian", `${who} checks it and signs`, `${who} needs to click "Sign" on their screen.`],
    ["seal", "Locking it so only you can open it", ""],
    ["receipt", "Telling Sondage it is done", "Sondage gets a receipt. Never the recording."],
  ];
}
function step(id, status, say, tech) {
  const li = $(`#seal-steps li[data-step="${id}"]`);
  if (!li) return;
  li.className = status;
  if (say !== undefined) $(".say", li).textContent = say;
  const all = $$("#seal-steps li");
  const done = all.filter((x) => x.classList.contains("done")).length;
  $("#seal-bar").style.width = `${Math.round((done / all.length) * 100)}%`;
  if (tech) $("#seal-tech").insertAdjacentHTML("beforeend", `<li class="done">${esc(li.dataset.label)}<span class="detail">${esc(tech)}</span></li>`);
}

$("#seal-retry").addEventListener("click", () => {
  if (state.room) return endAndSeal();
  loadHome();
});
$("#seal-resend").addEventListener("click", () => state.room?.resendManifest?.());
$("#seal-gohome").addEventListener("click", () => {
  stopSaveScene();
  teardownRoom();
  loadHome();
});

$("#end-rec").addEventListener("click", () => {
  const room = state.room;
  const early = firstVersion() && room && room.side < sidesCount();
  if (!confirm(!firstVersion() ? "Stop the recording and save it?" : early ? `Finish the Sitting now and save it?\n\nSide ${sideLetter(room.side + 1)} won't be recorded.` : "Stop the Sitting and save it?")) return;
  endAndSeal();
});

let saveScene = null;
function stopSaveScene() {
  saveScene?.destroy();
  saveScene = null;
  $("#save-scene").hidden = true;
}

async function endAndSeal() {
  if (firstVersion()) return endAndDeliver();
  stopSaveScene();
  const room = state.room;
  if (!room || room.sealing) return;
  room.sealing = true;
  show("seal");
  $("#seal-title").textContent = "Saving your recording…";
  $("#seal-lede").textContent = "Please keep this window open. This takes about a minute.";
  const who = callName(room.iv.historian.name) || "Your interviewer";
  $("#seal-steps").innerHTML = sealSteps(room.iv.historian.name).map(([id, label, say]) => `<li data-step="${id}" data-label="${esc(label)}"><span class="mark"></span><span>${esc(label)}<span class="say">${esc(say)}</span></span></li>`).join("");
  $("#seal-tech").innerHTML = "";
  $("#seal-bar").style.width = "0%";
  $("#seal-nudge").hidden = true;
  $("#seal-error").hidden = true;
  $("#seal-result").innerHTML = "";
  $("#seal-home").hidden = true;
  $("#seal-stuck").hidden = true;
  try {
    step("stop", "active");
    await stopOwnRecorders();
    const waitingFor = () => [...room.historianTracks.values()].filter((t) => !t.ended).length;
    const allEnded = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${room.iv.historian.name}'s part of the recording didn't finish arriving.`)), 180000);
      room.waiters.trackEnd = () => { if (waitingFor() === 0) { clearTimeout(t); resolve(); } };
      if (!sendControl(room.channel, { t: "end" })) { clearTimeout(t); reject(new Error("The call is not connected.")); }
      if (room.historianTracks.size > 0 && waitingFor() === 0) { clearTimeout(t); resolve(); }
    });
    step("stop", "done", "");
    step("collect", "active");
    await allEnded;
    const status = await S.rec.status(room.sessionId);
    for (const [id, claim] of room.historianTracks) {
      const got = status.find((s) => s.id === id);
      if (!got || got.chunks !== claim.chunks || got.link !== claim.finalChain) throw new Error(`${trackLabel(id)} arrived incomplete (${got?.chunks ?? 0} of ${claim.chunks} pieces).`);
    }
    step("collect", "done", "Every piece arrived.", `${room.historianTracks.size} part${room.historianTracks.size === 1 ? "" : "s"} complete`);

    step("manifest", "active");
    const built = await S.rec.manifest(room.sessionId, {
      session: { id: room.sessionId, title: room.iv.title, mediaType: room.iv.media_type, scheduledAt: room.iv.scheduled_at, startedAt: room.startedAt, endedAt: new Date().toISOString() },
      fellow: { name: state.me.user.name },
      historian: { name: room.iv.historian.name, signingPublicKey: room.iv.historian.signing_public_key },
    });
    step("manifest", "done", "", `Fingerprint ${built.manifestSha256.slice(0, 16).match(/.{4}/g).join(" ")}`);

    step("historian", "active");
    const bytes = new TextEncoder().encode(built.manifestText);
    const chunk = { track: "manifest", index: 0, bytes: bytes.buffer, sha256: await sha256Hex(bytes), meta: { capsuleId: built.capsuleId } };
    room.resendManifest = () => {
      $("#seal-nudge").hidden = true;
      step("historian", "active", `Sent again. ${who} needs to click "Sign" on their screen.`);
      room.sender.send(chunk);
    };
    let nudge;
    const sig = new Promise((resolve, reject) => {
      room.waiters.signature = { resolve, reject };
      room.waiters.signShown = () => step("historian", "active", `${who} can see the "Sign" button now.`);
      nudge = setTimeout(() => {
        step("historian", "active", `Still waiting for ${who}. If they don't see a "Sign" button, press "Send it again".`);
        $("#seal-nudge").hidden = false;
      }, 30000);
      setTimeout(() => reject(new Error(`${who} didn't sign in time.`)), 600000);
    });
    room.sender.send(chunk);
    const signed = await sig.finally(() => { clearTimeout(nudge); $("#seal-nudge").hidden = true; room.waiters.signature = null; });
    step("historian", "done", `Signed by ${room.iv.historian.name}.`);

    step("seal", "active");
    const result = await S.rec.seal(room.sessionId, signed.signature, room.iv.historian.signing_public_key);
    const ts = result.receipt.timestamp;
    step("seal", "done", "Locked.", ts.status === "granted" ? `Time certified: ${new Date(ts.genTime).toLocaleString()}` : ts.status === "not-requested" ? "Time certification is turned off." : "The time certification service wasn't reachable.");

    step("receipt", "active");
    try {
      await S.api("POST", `/api/v1/interviews/${room.iv.id}/capsule`, { receipt: result.receipt });
      step("receipt", "done", "Done.");
    } catch (ex) {
      step("receipt", "done", "Sondage will be told later. Your recording is safe.", `Not sent: ${ex.message}`);
    }
    sendControl(room.channel, { t: "sealed", capsuleId: result.receipt.capsuleId, manifestSha256: result.receipt.manifestSha256 });
    setTimeout(teardownRoom, 1500);

    $("#seal-title").textContent = "Your recording is saved.";
    $("#seal-lede").textContent = "It is locked so only you can open it. You can listen to it any time.";
    $("#seal-bar").style.width = "100%";
    $("#seal-home").hidden = false;
  } catch (ex) {
    room.sealing = false;
    const active = $("#seal-steps li.active");
    if (active) active.className = "failed";
    $("#seal-title").textContent = "We need a little help";
    $("#seal-lede").textContent = "Don't worry. Everything you said is still saved on this computer. Please call your Sondage helper.";
    $("#seal-error").textContent = ex.message;
    $("#seal-error").hidden = false;
    $("#seal-stuck").hidden = false;
    console.error(ex);
  }
}

// ---------------------------------------------------------------- File Away (first version)
//
// The last side ends (or a pause ran out). The Scholar's last pieces arrive; each side's
// archival and record-ready files are filed in the Speaker's archive with the
// recording's record; the archive is copied to every place on the Recording
// destination; the Family Liaison can already see it there; Sondage is told (the
// audio report goes to the Licensed Sound Professional) and the Speaker gets an email.
// The Scholar keeps no copy.

function deliverSteps({ name, solo, places, liaison }) {
  const who = callName(name) || "your Legacy Scholar";
  return [
    ["arrived", solo ? "Your voice is all here" : `Both voices arrived: yours and ${who}'s`, ""],
    ["save", "Filing it in your archive", ""],
    ["copy", places > 1 ? `Copying it to your ${places - 1 === 1 ? "other place" : `${places - 1} other places`}` : "Copying it to your other places", ""],
    ["liaison", liaison ? `Shared with ${liaison}, your Family Liaison` : "Shared with your Family Liaison", ""],
    ["email", "Sending you a confirming email", ""],
  ];
}
// Each side's first start and last end, from the room's start/pause times.
function sideSpans(times) {
  const by = new Map();
  for (const t of times || []) {
    const s = by.get(t.side) || { side: t.side, startedAt: t.startedAt, endedAt: t.endedAt };
    if (t.startedAt < s.startedAt) s.startedAt = t.startedAt;
    if (t.endedAt && (!s.endedAt || t.endedAt > s.endedAt)) s.endedAt = t.endedAt;
    by.set(t.side, s);
  }
  return [...by.values()];
}

async function endAndDeliver() {
  const room = state.room;
  if (!room || room.sealing) return;
  room.sealing = true;
  room.stopped = true;
  stopPauseClock();
  const dest = await R.destinations().catch(() => ({ places: [], liaison: null }));
  const words = R.recordingWords(room.iv);
  const unfinished = room.endedReason === "paused_too_long";
  show("seal");
  $("#seal-title").textContent = unfinished ? "The pause ran out. Filing your cassette as it is…" : "Filing away…";
  $("#seal-lede").textContent = "Please keep this window open.";
  $("#seal-steps").innerHTML = deliverSteps({ name: room.iv.historian?.name, solo: room.solo, places: dest.places.length, liaison: dest.liaison?.name }).map(([id, label, say]) => `<li data-step="${id}" data-label="${esc(label)}"><span class="mark"></span><span>${esc(label)}<span class="say">${esc(say)}</span></span></li>`).join("");
  $("#seal-tech").innerHTML = "";
  $("#seal-bar").style.width = "0%";
  for (const id of ["seal-nudge", "seal-error", "seal-home", "seal-stuck"]) $(`#${id}`).hidden = true;
  $("#seal-result").innerHTML = "";
  const f = state.me.fellow || {};
  const args = R.recordingArgs(room.iv);
  const label = args.type === "season_episode" ? args.episode : `${args.type === "private_addendum" ? "addendum" : "voice-capsule"}-${pad2(args.number)}`;
  $("#archive-scroll-inner").textContent = R.archiveText({ seasonKey: f.season?.key || "", label, sides: Math.max(1, room.side || 1), solo: room.solo, date: new Date(room.startedAt || Date.now()).toLocaleDateString("en-CA") });
  $("#archive-scroll").hidden = false;
  // The cassette comes out of the recorder, goes into its case, the case's card is
  // written, and it goes on the stack: each when its step has really happened.
  stopSaveScene();
  const fellowFirst = first(state.me.user.name);
  const shortDate = new Date().toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  try {
    if (SaveScene.supported()) {
      $("#save-scene").hidden = false;
      const earlier = (state.me.interviews || []).filter((iv) => iv.status === "sealed" && iv.id !== room.iv.id).map((iv) => `${R.recordingWords(iv)} · ${fellowFirst}`).slice(-4);
      saveScene = new SaveScene($("#save-scene"), {
        label: `${words} · ${fellowFirst}`,
        side: sideLetter(Math.max(1, room.side || 1)),
        card: [words, room.solo ? `${state.me.user.name}, on their own` : `${state.me.user.name} with ${room.iv.historian.name}`, new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })],
        spine: `${words} · ${fellowFirst} · ${shortDate}`,
        earlier,
      });
    }
  } catch (ex) {
    console.warn("No saving picture on this computer", ex);
    stopSaveScene();
  }
  try {
    step("arrived", "active");
    room.endedAt ||= new Date().toISOString();
    if (room.recording) await stopOwnRecorders();
    saveScene?.go("stop");
    const waitingFor = () => [...room.historianTracks.values()].filter((t) => !t.ended).length;
    if (room.solo) {
      step("arrived", "done", "Every piece is saved on this computer.");
    } else if (room.historianTracks.size === 0 && room.channel?.readyState !== "open") {
      step("arrived", "done", "Nothing arrived from your Legacy Scholar's side. Your own voice is saved.");
    } else {
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`${room.iv.historian.name}'s side of the recording didn't finish arriving.`)), 180000);
        room.waiters.trackEnd = () => { if (waitingFor() === 0) { clearTimeout(t); resolve(); } };
        sendControl(room.channel, { t: "end" });
        if (room.historianTracks.size > 0 && waitingFor() === 0) { clearTimeout(t); resolve(); }
      });
      const status = await S.rec.status(room.sessionId);
      for (const [id, claim] of room.historianTracks) {
        const got = status.find((x) => x.id === id);
        if (!got || got.chunks !== claim.chunks || got.link !== claim.finalChain) throw new Error(`${trackLabel(id)} arrived incomplete (${got?.chunks ?? 0} of ${claim.chunks} pieces).`);
      }
      step("arrived", "done", "Every piece arrived, and was checked.");
    }

    step("save", "active");
    const result = await S.rec.deliver({
      sessionId: room.sessionId, seasonKey: f.season?.key, ...args, startedAt: room.startedAt, endedAt: room.endedAt, interviewId: room.iv.id,
      sides: sideSpans(room.sideTimes), sideMinutes: state.me?.sitting?.side_minutes, endedReason: room.endedReason || "completed", solo: room.solo,
      people: { fellow: state.me.user.name, scholar: room.solo ? null : room.iv.historian.name },
    });
    const secs = Math.round(result.durationSeconds);
    const length = secs < 60 ? `${secs} seconds` : `${Math.round(secs / 60)} minute${Math.round(secs / 60) === 1 ? "" : "s"}`;
    const sidesWord = result.sides.length > 1 ? `Sides ${result.sides.map((x) => sideLetter(x.side)).join(" and ")}` : `Side ${sideLetter(result.sides[0].side)}`;
    step("save", "done", result.sync ? `In your ${result.sync.label} folder.` : "In your archive folder on this computer.",
      `Archive version ${result.version} · ` + result.files.join(" · ") + " · " + result.sides.map((x) => `${sideLetter(x.side)} SHA-512 ${x.sha512.slice(0, 16)}…`).join(" · "));
    saveScene?.go("label");
    // The Scholar's page can now discard its copy.
    sendControl(room.channel, { t: "sealed", capsuleId: result.label, manifestSha256: result.sides[0].sha512, delivered: true });

    // Every other place on the Recording destination (copied while filing), and Dropbox.
    step("copy", "active");
    const results = await S.outbox.flush();
    const uploads = results.filter((r) => r.kind === "upload");
    const storage = await S.storage.status();
    const copies = result.copies || [];
    const dropboxOk = !storage.connected || (uploads.length > 0 && uploads.every((r) => r.ok));
    const missed = copies.filter((c) => !c.ok);
    const allOk = !missed.length && dropboxOk;
    const placesDone = copies.filter((c) => c.ok).length + (storage.connected && dropboxOk ? 1 : 0);
    step("copy", allOk ? "done" : "waiting",
      allOk ? `${placesDone ? `Copied to ${placesDone} more place${placesDone === 1 ? "" : "s"}, and checked.` : "Saved."}${result.sync ? ` The ${result.sync.label} app copies it to the cloud.` : ""}`
      : missed.length ? `${missed.map((m) => m.label).join(", ")}: ${missed[0].error} It will be copied next time.` : "Dropbox isn't finished yet. It will finish on its own when the internet is on.");
    if (allOk) saveScene?.go("shelf");
    const liaison = dest.liaison;
    step("liaison", liaison?.shared_at ? "done" : "waiting", liaison?.shared_at ? `${liaison.name} can see it in your archive folder.` : "Your Legacy Scholar will share your archive folder with them.");
    const mail = results.find((r) => r.kind === "email");
    step("email", mail?.ok ? "done" : "waiting", mail?.ok ? "Sent." : "It will be sent when the internet is on.");

    setTimeout(teardownRoom, 1500);
    $("#archive-scroll").hidden = true;
    $("#seal-title").textContent = unfinished ? "Filed away, as an unfinished cassette." : "Filed away.";
    $("#seal-lede").textContent = `${words} · ${sidesWord} · ${length}. Kept in ${1 + copies.filter((c) => c.ok).length + (storage.connected && dropboxOk ? 1 : 0)} place${copies.length || storage.connected ? "s" : ""}. Held by you alone.`;
    $("#seal-bar").style.width = "100%";
    $("#seal-home").textContent = "Go to my home page";
    $("#seal-home").dataset.go = "home";
    $("#seal-home").hidden = false;
  } catch (ex) {
    room.sealing = false;
    $("#archive-scroll").hidden = true;
    const active = $("#seal-steps li.active");
    if (active) active.className = "failed";
    $("#seal-title").textContent = "We need a little help";
    $("#seal-lede").textContent = "Don't worry. Everything you said is still saved on this computer. Please call your Legacy Scholar.";
    $("#seal-error").textContent = ex.message;
    $("#seal-error").hidden = false;
    $("#seal-stuck").hidden = false;
    console.error(ex);
  }
}
S.rec.onDeliver?.((m) => {
  if (m.step === "saving") $('#seal-steps li[data-step="save"] .say')?.replaceChildren(`Side ${m.side}…`);
  if (m.step === "copy") $('#seal-steps li[data-step="copy"] .say')?.replaceChildren(`To ${m.to}…`);
});
S.outbox.onProgress((m) => {
  if (m.total && m.label === "recording") $('#seal-steps li[data-step="copy"] .say')?.replaceChildren(`${Math.floor((m.done / m.total) * 100)}%`);
});

// ---------------------------------------------------------------- where Sittings are kept (setup, first version)

async function showStorageSetup() {
  show("storage");
  $("#storage-error").hidden = true;
  const st = await renderStorage("#storage-list");
  renderFolderChoices("#storage-folders", st.folder, { primary: true });
  $("#storage-connect").hidden = !st.available || st.connected;
  $("#storage-none").hidden = st.folder.options.length > 0;
}
// A button for each folder this computer keeps in step with the cloud (and isn't used yet).
function renderFolderChoices(box, folder, { primary = false } = {}) {
  const options = (folder.options || []).filter((o) => o.path !== folder.synced?.path);
  $(box).innerHTML = options.map((o, i) => `<button class="${primary && i === 0 ? "primary" : ""}" data-use-folder="${esc(o.path)}">Keep them in my ${esc(o.label)}</button>`).join("");
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-use-folder]");
  if (!b) return;
  try {
    await S.folder.use(b.dataset.useFolder);
    if (!$("#view-storage").hidden) loadHome();
    else loadSettings();
  } catch (ex) {
    alert(ex.message);
  }
});
// Room left in the Senior Fellow's Dropbox, in plain words.
const sittingMinutes = () => state.me?.sitting?.minutes || 60;
const gb = (bytes) => `${(bytes / 1e9).toFixed(bytes < 10e9 ? 1 : 0)} GB`;
async function dropboxRoom() {
  // Sittings keep both cameras' video now, so allow for it.
  return S.storage.space(sittingMinutes(), true).catch(() => null);
}
function roomWords(space) {
  if (!space) return "";
  if (space.sittings < 1) return `Full: ${gb(space.free)} left, not enough for a Sitting. Ask your family or Sondage to add space to this Dropbox.`;
  return `${gb(space.free)} free, room for about ${space.sittings} more Sitting${space.sittings === 1 ? "" : "s"}`;
}

async function renderStorage(list) {
  const st = await S.storage.status();
  const c = await S.config.get();
  const folder = await S.folder.status().catch(() => ({ archiveDir: c.archiveDir, options: [] }));
  const space = st.connected ? await dropboxRoom() : null;
  const low = space && space.sittings < 2;
  const here = folder.synced
    ? `<li class="done"><span class="mark">✓</span><span>Your ${esc(folder.synced.label)}<span class="sub">The ${esc(folder.synced.label)} app copies each Sitting to the cloud · ${esc(folder.archiveDir)}</span></span></li>`
    : `<li class="done"><span class="mark">✓</span><span>This computer<span class="sub">${esc(folder.archiveDir)}</span></span></li>`;
  // Connecting Dropbox directly is offered only when Sondage has set up its Dropbox app.
  const dropboxRow = st.available || st.connected
    ? `<li class="${st.connected ? (low ? "warn" : "done") : ""}"><span class="mark">${st.connected ? (low ? "!" : "✓") : "…"}</span><span>Your Dropbox<span class="sub">${st.connected ? esc([st.email || "Connected", roomWords(space)].filter(Boolean).join(" · ")) : "Not connected yet"}</span></span></li>`
    : "";
  const check = await S.archive.lastCheck().catch(() => null);
  const when = check ? new Date(check.at).toLocaleDateString(undefined, { day: "numeric", month: "long" }) : "";
  const checkRow = !check || !check.objects ? ""
    : check.ok ? `<li class="done"><span class="mark">✓</span><span>Checked ${esc(when)}<span class="sub">All ${check.files} files are exactly as they were saved.</span></span></li>`
    : `<li class="warn"><span class="mark">!</span><span>Checked ${esc(when)}: something has changed<span class="sub">${esc(check.problems[0] || "")} Please call Sondage.</span></span></li>`;
  $(list).innerHTML = here + dropboxRow + checkRow;
  return { ...st, space, folder };
}
async function connectDropbox(button, errorEl) {
  button.disabled = true;
  const before = button.textContent;
  button.textContent = "Waiting for Dropbox…";
  try {
    await S.storage.connect();
    return true;
  } catch (ex) {
    if (errorEl) { $(errorEl).textContent = ex.message; $(errorEl).hidden = false; }
    else alert(ex.message);
    return false;
  } finally {
    button.disabled = false;
    button.textContent = before;
  }
}
$("#storage-connect").addEventListener("click", async () => {
  if (await connectDropbox($("#storage-connect"), "#storage-error")) {
    await renderStorage("#storage-list");
    setTimeout(loadHome, 1200);
  }
});
$("#storage-skip").addEventListener("click", async () => {
  await S.config.set({ storageSkipped: true });
  loadHome();
});

// ---------------------------------------------------------------- my life story

async function loadStory() {
  show("story");
  const box = $("#story-timeline");
  box.innerHTML = "";
  $("#story-message").hidden = true;
  try {
    const data = await S.api("GET", "/api/v1/fellow/timeline");
    // Photos and scans are loaded from the Sondage website.
    mountTimeline(box, data, { editable: false, assetBase: state.config.serverUrl });
  } catch {
    $("#story-message").textContent = "We can't show your life story right now. Check that the internet is on.";
    $("#story-message").hidden = false;
  }
}

// ---------------------------------------------------------------- my recordings

async function loadVault() {
  show("vault");
  state.config = await S.config.get();
  $("#vault-path").textContent = state.config.vaultDir;
  const list = await S.vault.list();
  state.capsules = list;
  $("#capsules").innerHTML = list.length
    ? list.map((r, i) => `
      <article class="card capsule-card">
        <div>
          <h3>${esc(r.session?.title || "My interview")}</h3>
          <p class="big">Recorded ${esc(longDate(r.sealedAt))}</p>
        </div>
        <div class="actions">
          <button class="primary" data-listen="${i}" ${r.present ? "" : "disabled"}>Listen</button>
          <button data-verify="${i}" ${r.present ? "" : "disabled"}>Check it is safe</button>
          <button data-certificate="${i}">Print a certificate</button>
        </div>
        <p class="check-result" hidden></p>
      </article>`).join("")
    : `<p class="empty">Nothing here yet. Your interview will appear here after it is saved.</p>`;
}
$("#vault-change").addEventListener("click", async () => { if (await S.config.chooseVault()) loadVault(); });
document.addEventListener("click", async (e) => {
  const v = e.target.closest("[data-verify]");
  if (v) {
    const r = state.capsules[+v.dataset.verify];
    const out = $(".check-result", v.closest(".capsule-card"));
    out.hidden = false;
    out.className = "check-result";
    out.textContent = "Checking…";
    v.disabled = true;
    try {
      const res = await S.vault.verify(r.capsulePath, r.receiptPath);
      out.className = `check-result ${res.ok ? "good" : "bad"}`;
      out.textContent = res.ok ? "✓ Yes. It is safe and has not been changed." : "There is a problem with this recording. Please call your Sondage helper.";
      out.title = res.checks.filter((c) => !c.ok).map((c) => c.name).join("; ");
    } catch (ex) {
      out.className = "check-result bad";
      out.textContent = "We couldn't check it. Please call your Sondage helper.";
    }
    v.disabled = false;
  }
  const l = e.target.closest("[data-listen]");
  if (l) openListen(state.capsules[+l.dataset.listen]);
  const c = e.target.closest("[data-certificate]");
  if (c) S.vault.certificate(state.capsules[+c.dataset.certificate].receiptPath).catch(() => alert("We couldn't make the certificate. Please call your Sondage helper."));
});

// ---------------------------------------------------------------- listening

async function openListen(r) {
  show("listen");
  $("#listen-title").textContent = r.session?.title || "My interview";
  $("#listen-date").textContent = "Opening…";
  $("#listen-media").innerHTML = "";
  const { tracks } = await S.vault.listen(r.capsulePath);
  $("#listen-date").textContent = `Recorded ${longDate(r.sealedAt)}`;
  // Every part plays at the moment it was recorded, so everyone is heard in step.
  const els = tracks.map((t) => {
    const m = document.createElement(t.kind === "video" ? "video" : "audio");
    m.src = t.url;
    m.preload = "auto";
    m.dataset.offset = t.offset || 0;
    if (t.kind === "video") { m.muted = true; m.playsInline = true; m.style.width = "48%"; m.style.marginRight = "2%"; }
    $("#listen-media").appendChild(m);
    return m;
  });
  await Promise.all(els.map((m) => new Promise((r) => (m.readyState >= 1 ? r() : (m.onloadedmetadata = r, m.onerror = r)))));
  const audio = els.filter((m) => m.tagName === "AUDIO");
  const len = (m) => (Number.isFinite(m.duration) ? m.duration : 0);
  const total = Math.max(1, ...audio.map((m) => +m.dataset.offset + len(m)));
  // One clock for the whole interview; each part follows it.
  const clock = { at: 0, playing: false, since: 0 };
  const now = () => (clock.playing ? clock.at + (performance.now() - clock.since) / 1000 : clock.at);
  const sync = (force) => {
    const t = now();
    for (const m of els) {
      const local = t - +m.dataset.offset;
      const inside = local >= 0 && (len(m) === 0 || local < len(m));
      if (clock.playing && inside) {
        if (force || m.paused || Math.abs(m.currentTime - local) > 0.35) m.currentTime = local;
        if (m.paused) m.play().catch(() => {});
      } else {
        if (!m.paused) m.pause();
        if (force && inside) m.currentTime = local;
      }
    }
    $("#play-time").textContent = fmtClock(Math.min(t, total));
    $("#seek").value = Math.round((Math.min(t, total) / total) * 1000);
    if (t >= total && clock.playing) { clock.at = total; clock.playing = false; $("#play").textContent = "▶"; }
  };
  const btn = $("#play");
  btn.textContent = "▶";
  btn.onclick = () => {
    if (clock.playing) { clock.at = now(); clock.playing = false; btn.textContent = "▶"; btn.ariaLabel = "Play"; }
    else { if (clock.at >= total) clock.at = 0; clock.since = performance.now(); clock.playing = true; btn.textContent = "❚❚"; btn.ariaLabel = "Pause"; }
    sync(true);
  };
  $("#seek").oninput = (e) => {
    clock.at = (e.target.value / 1000) * total;
    clock.since = performance.now();
    sync(true);
  };
  state.listen = { els, timer: setInterval(() => sync(false), 250) };
  sync(true);
}
function stopListening() {
  clearInterval(state.listen?.timer);
  state.listen?.els.forEach((m) => { m.pause(); m.removeAttribute("src"); m.load(); });
  state.listen = null;
}

// ---------------------------------------------------------------- help

async function loadSettings() {
  show("settings");
  state.config = await S.config.get();
  $("#safety-help").hidden = !on("safety_copies");
  $("#storage-help").hidden = !firstVersion();
  if (firstVersion()) {
    const st = await renderStorage("#storage-help-list");
    renderFolderChoices("#storage-help-folders", st.folder);
    $("#storage-help-connect").hidden = !st.available || st.connected;
    $("#storage-help-disconnect").hidden = !st.connected;
  }
  const k = await S.keys.status();
  if (!state.me) state.me = await S.api("GET", "/api/v1/me").catch(() => null);
  // This computer's own list, or (after getting the key back on a new computer) the account's.
  let contacts = await S.keys.contacts().catch(() => []);
  if (!contacts.length) contacts = state.me?.fellow?.safety_contacts || [];
  $("#helpers-list").innerHTML = contacts.filter((c) => c.role === "family").map((c) => `<li><span class="mark">✓</span><span>${esc(c.name)}<span class="sub">${esc(c.email)}</span></span></li>`).join("")
    + `<li><span class="mark">✓</span><span>Sondage<span class="sub">Only after calling you to check</span></span></li>`;
  const people = (state.me?.fellow?.safety_contacts || []).filter((c) => c.role === "family");
  $("#heirs-saved").hidden = true;
  $("#heirs-list").innerHTML = people.length
    ? people.map((c) => `<label class="tick"><input type="checkbox" name="heir" value="${c.id}" ${c.heir ? "checked" : ""}> ${esc(c.name)} may open my recordings</label>`).join("")
    : `<p class="small">Set up your helpers first.</p>`;
  $("#settings-facts").innerHTML = `
    <dt>Signed in as</dt><dd>${esc(state.config.user?.name)} (${esc(state.config.user?.email)})</dd>
    <dt>Sondage server</dt><dd class="mono">${esc(state.config.serverUrl)}</dd>
    ${k.fingerprint ? `<dt>Key fingerprint</dt><dd class="mono">${esc(k.fingerprint)}</dd>` : ""}
    <dt>Key storage</dt><dd>${state.config.keychain ? "This computer's keychain" : "A file only this user can read (no keychain on this system)"}</dd>
    <dt>Recordings folder</dt><dd class="mono">${esc(firstVersion() ? state.config.archiveDir : state.config.vaultDir)}</dd>
    <dt>Time certification</dt><dd class="mono">${esc(state.config.tsaUrl || "off")}</dd>
    <dt>App version</dt><dd>${esc(state.config.version)}</dd>`;
}
$("#resend-safety").addEventListener("click", () => startSending([1, 2, 0]));
$("#storage-help-connect").addEventListener("click", async () => {
  if (await connectDropbox($("#storage-help-connect"))) loadSettings();
});
$("#storage-help-disconnect").addEventListener("click", async () => {
  if (!confirm("Disconnect Dropbox on this computer?\n\nSittings already in Dropbox stay there. New Sittings are saved on this computer until a Dropbox is connected again.")) return;
  await S.storage.disconnect();
  loadSettings();
});
$("#storage-help-choose").addEventListener("click", async () => {
  if (await S.folder.choose()) loadSettings();
});
$("#storage-help-open").addEventListener("click", async () => {
  const c = await S.config.get();
  S.vault.reveal(c.lastSitting?.master || c.archiveDir);
});
$("#heirs-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const ids = $$('#heirs-list input[name="heir"]:checked').map((i) => +i.value);
  try {
    await S.api("PUT", "/api/v1/heirs", { heir_contact_ids: ids });
    state.me = await S.api("GET", "/api/v1/me");
    $("#heirs-saved").hidden = false;
  } catch (ex) {
    alert(ex.message);
  }
});
$("#sign-out").addEventListener("click", async () => {
  if (!confirm("Sign out of Sondage on this computer?")) return;
  await S.auth.signOut();
  boot();
});

boot().catch((e) => {
  document.body.insertAdjacentHTML("beforeend", `<p class="problem">${esc(e.message)}</p>`);
  console.error(e);
});

// ---------------------------------------------------------------- my journal
// Private by default. Unlike the sealed interview, entries can be changed or deleted,
// and every change keeps the earlier words as a version. Words can be highlighted
// (==like this==) or crossed out (~~like this~~), the way you would on paper.

const journal = { data: null, selected: null, editing: null, writing: false, prompt: null, voice: null, removeVoice: false, rec: null, urls: [] };

function freeJournalUrls() {
  journal.urls.forEach((u) => URL.revokeObjectURL(u));
  journal.urls = [];
}

// ==highlight== and ~~cross out~~ <-> what the page shows
function markedToHtml(text) {
  return esc(text || "")
    .replace(/==([\s\S]+?)==/g, "<mark>$1</mark>")
    .replace(/~~([\s\S]+?)~~/g, "<s>$1</s>")
    .replace(/\n/g, "<br>");
}
function htmlToMarked(root) {
  const walk = (node) => {
    let out = "";
    node.childNodes.forEach((n, i) => {
      if (n.nodeType === Node.TEXT_NODE) return (out += n.nodeValue);
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const tag = n.tagName;
      if (tag === "BR") return (out += "\n");
      let inner = walk(n);
      const bg = n.style?.backgroundColor;
      const highlighted = tag === "MARK" || (bg && bg !== "transparent" && !/rgba\(0, 0, 0, 0\)/.test(bg));
      const crossed = tag === "S" || tag === "STRIKE" || tag === "DEL" || /line-through/.test(n.style?.textDecoration || n.style?.textDecorationLine || "");
      if (crossed && inner.trim()) inner = `~~${inner}~~`;
      if (highlighted && inner.trim()) inner = `==${inner}==`;
      if ((tag === "DIV" || tag === "P") && i > 0 && !out.endsWith("\n")) out += "\n";
      out += inner;
    });
    return out;
  };
  return walk(root).replace(/====/g, "").replace(/~~~~/g, "").replace(/ /g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

async function loadJournal(selectId) {
  show("journal");
  stopVoice();
  freeJournalUrls();
  journal.writing = false;
  $("#panel-read").hidden = false;
  $("#write-form").hidden = true;
  try {
    journal.data = await S.api("GET", "/api/v1/journal");
  } catch {
    $("#journal-sheet").innerHTML = `<p class="problem">We can't open your journal right now. Check that the internet is on.</p>`;
    return;
  }
  const { prompts, entries } = journal.data;
  journal.selected = entries.find((e) => e.id === selectId) || entries.find((e) => e.id === journal.selected?.id) || entries[0] || null;
  // The historian's questions: small notes in the side panel.
  $("#journal-prompts").innerHTML = prompts.map((p, i) => `
    <div class="sticky" style="--tilt: ${i % 2 ? 0.8 : -1}deg">
      <p class="sticky-from">A question from ${esc(callName(p.from))}</p>
      <p class="sticky-q">${esc(p.text)}</p>
      <div class="buttons"><button class="primary" data-answer="${p.id}">Write about this</button><button class="quiet" data-dismiss="${p.id}">Not now</button></div>
    </div>`).join("");
  $("#journal-pages").innerHTML = entries.length
    ? entries.map((e) => `
      <li><button type="button" data-page="${e.id}" class="${e.id === journal.selected?.id ? "on" : ""}">
        <span class="pg-date">${esc(longDate(e.written_on + "T12:00:00"))}</span>
        <span class="pg-words">${esc((e.body || "").replace(/==|~~/g, "").slice(0, 64) || "A voice recording")}${(e.body || "").length > 64 ? "…" : ""}</span>
      </button></li>`).join("")
    : `<li class="pg-empty">No pages yet.</li>`;
  showPage(journal.selected);
}

function showPage(e) {
  const sheet = $("#journal-sheet");
  if (!e) {
    sheet.innerHTML = `<p class="words empty-page">This notebook is waiting for you.<br>Press "Write something new" to start.</p>`;
    return;
  }
  sheet.innerHTML = `
    <article class="page-entry">
      <p class="page-date">${esc(longDate(e.written_on + "T12:00:00"))}${e.era ? ` · ${esc(e.era.title)}` : ""}<span class="${e.shared_with_historian ? "shared" : "private"}">${e.shared_with_historian ? "Shared" : "Only you"}</span></p>
      ${e.prompt ? `<p class="page-answering">Answering: “${esc(e.prompt.text)}”</p>` : ""}
      ${e.body ? `<p class="words">${markedToHtml(e.body)}</p>` : ""}
      ${e.voice ? `<button data-play="${e.id}">▶ Listen to my voice</button><div data-audio="${e.id}"></div>` : ""}
      <div class="page-actions"><button class="quiet" data-edit="${e.id}">Change this page</button><button class="quiet" data-delete="${e.id}">Delete</button>${e.versions_count ? `<span class="small muted">${e.versions_count} earlier version${e.versions_count === 1 ? "" : "s"} kept</span>` : ""}</div>
    </article>`;
}

$("#view-journal").addEventListener("click", async (ev) => {
  const t = ev.target.closest("button");
  if (!t || t.closest("#write-form")) return;
  if (t.id === "journal-new") return openWrite(null, null);
  if (t.dataset.page) {
    journal.selected = journal.data.entries.find((e) => String(e.id) === t.dataset.page);
    $$("#journal-pages button").forEach((b) => b.classList.toggle("on", b === t));
    return showPage(journal.selected);
  }
  if (t.dataset.answer) return openWrite(null, journal.data.prompts.find((p) => String(p.id) === t.dataset.answer));
  if (t.dataset.dismiss) {
    await S.api("POST", `/api/v1/journal/prompts/${t.dataset.dismiss}/dismiss`).catch(() => {});
    return loadJournal();
  }
  if (t.dataset.edit) return openWrite(journal.data.entries.find((e) => String(e.id) === t.dataset.edit), null);
  if (t.dataset.delete) {
    if (!confirm("Delete this page from your journal?\n\nThis can't be undone.")) return;
    await S.api("DELETE", `/api/v1/journal/${t.dataset.delete}`);
    journal.selected = null;
    return loadJournal();
  }
  if (t.dataset.play) {
    t.disabled = true;
    t.textContent = "Opening…";
    try {
      const { type, bytes } = await S.apiBytes(`/api/v1/journal/${t.dataset.play}/voice`);
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      journal.urls.push(url);
      $(`[data-audio="${t.dataset.play}"]`).innerHTML = `<audio controls autoplay src="${url}"></audio>`;
      t.remove();
    } catch {
      t.disabled = false;
      t.textContent = "▶ Listen to my voice";
      alert("We can't play this right now. Check that the internet is on.");
    }
  }
});

async function openWrite(entry, prompt) {
  if ($("#view-journal").hidden) show("journal");
  stopVoice();
  journal.writing = true;
  journal.editing = entry;
  journal.prompt = prompt || (entry?.prompt ? { id: entry.prompt.id, text: entry.prompt.text } : null);
  journal.voice = null;
  journal.removeVoice = false;
  journal.versions = [];
  $("#panel-read").hidden = true;
  $("#write-form").hidden = false;
  const date = longDate(entry?.written_on ? entry.written_on + "T12:00:00" : new Date().toISOString());
  $("#journal-sheet").innerHTML = `
    <div class="write-page">
      <p class="page-date">${esc(date)}${entry ? " · changing this page" : ""}</p>
      ${journal.prompt ? `<p class="page-answering">Answering: “${esc(journal.prompt.text)}”${prompt?.from ? ` · ${esc(callName(prompt.from))}` : ""}</p>` : ""}
      <div class="ruled editor" id="write-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="What would you like to say?" data-placeholder="Start anywhere. A smell, a song, a name…"></div>
    </div>`;
  $("#write-body").innerHTML = markedToHtml(entry?.body || "");
  const eras = journal.data?.eras || [];
  $("#write-era").innerHTML = `<option value="">Not sure, or about today</option>` + eras.map((e) => `<option value="${e.id}">${esc(e.title)} (${e.start_year}–${e.end_year || "now"})</option>`).join("");
  $("#write-era").value = entry?.era?.id || "";
  const h = callName(journal.data?.historian);
  $("#write-share-label").textContent = h ? `Let ${h} read this` : "Let my historian read this";
  // Answering the historian's own question: sharing is the natural default.
  $("#write-share").checked = entry ? entry.shared_with_historian : !!prompt;
  $("#write-error").hidden = true;
  voiceUi(entry?.voice ? "existing" : "idle");
  $("#versions-box").hidden = true;
  $("#write-body").focus();
  if (entry?.versions_count) {
    try {
      journal.versions = (await S.api("GET", `/api/v1/journal/${entry.id}/versions`)).versions;
      $("#versions-list").innerHTML = journal.versions.map((v) => `
        <li><span class="v-when">Until ${esc(longDate(v.written_until))}, ${esc(longTime(v.written_until))}</span>
          <span class="v-words">${markedToHtml((v.body || "").slice(0, 140))}${(v.body || "").length > 140 ? "…" : ""}</span>
          <button type="button" class="tool-plain" data-restore="${v.id}">Use these words again</button></li>`).join("");
      $("#versions-box").hidden = false;
    } catch {}
  }
}

// Highlight and cross out: the buttons act on the words chosen in the page.
function markSelection(kind) {
  const editor = $("#write-body");
  const sel = getSelection();
  if (!editor || !sel.rangeCount || sel.isCollapsed || !editor.contains(sel.anchorNode)) {
    $("#write-error").textContent = "First choose some words on the page with the mouse.";
    $("#write-error").hidden = false;
    return;
  }
  $("#write-error").hidden = true;
  if (kind === "highlight") {
    const on = document.queryCommandValue("hiliteColor");
    const already = on && !/transparent|rgba\(0, 0, 0, 0\)/.test(on);
    document.execCommand("styleWithCSS", false, true);
    document.execCommand("hiliteColor", false, already ? "transparent" : "#fff1a0");
  } else if (kind === "strike") {
    document.execCommand("styleWithCSS", false, false);
    document.execCommand("strikeThrough");
  } else {
    document.execCommand("removeFormat");
    document.execCommand("hiliteColor", false, "transparent");
  }
}
for (const [id, kind] of [["#tool-highlight", "highlight"], ["#tool-strike", "strike"], ["#tool-clear", "clear"]]) {
  $(id).addEventListener("mousedown", (e) => e.preventDefault()); // keep the chosen words chosen
  $(id).addEventListener("click", () => markSelection(kind));
}
document.addEventListener("paste", (e) => {
  if (e.target.closest?.("#write-body")) { e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain")); }
});
$("#view-journal").addEventListener("click", (ev) => {
  const t = ev.target.closest("#write-form [data-restore]");
  if (!t) return;
  const v = journal.versions?.find((x) => String(x.id) === t.dataset.restore);
  if (v) { $("#write-body").innerHTML = markedToHtml(v.body); $("#write-body").focus(); }
});

function voiceUi(mode) {
  $("#voice-idle").hidden = !(mode === "idle");
  $("#voice-live").hidden = mode !== "live";
  $("#voice-done").hidden = !(mode === "done" || mode === "existing");
  $("#voice-again").textContent = mode === "existing" ? "Record a new one instead" : "Record again";
  if (mode === "existing") $("#voice-preview").removeAttribute("src");
  $("#voice-preview").hidden = mode === "existing";
}

async function startVoice() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
    const mr = new MediaRecorder(stream, type ? { mimeType: type } : {});
    const parts = [];
    mr.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const t0 = Date.now();
    const timer = setInterval(() => {
      const s = Math.floor((Date.now() - t0) / 1000);
      $("#voice-timer").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      if (s >= 600) stopVoice(true); // ten minutes at most per note
    }, 250);
    journal.rec = { mr, stream, timer, parts, done: new Promise((r) => (mr.onstop = r)) };
    mr.start(1000);
    $("#voice-timer").textContent = "0:00";
    voiceUi("live");
  } catch {
    alert("We can't use the microphone. Check that it is plugged in, then try again.");
  }
}

async function stopVoice(keep = false) {
  const r = journal.rec;
  if (!r) return;
  journal.rec = null;
  clearInterval(r.timer);
  if (r.mr.state !== "inactive") r.mr.stop();
  await r.done;
  r.stream.getTracks().forEach((t) => t.stop());
  if (!keep) return;
  const blob = new Blob(r.parts, { type: r.mr.mimeType || "audio/webm" });
  journal.voice = blob;
  journal.removeVoice = false;
  const url = URL.createObjectURL(blob);
  journal.urls.push(url);
  $("#voice-preview").src = url;
  voiceUi("done");
}

$("#voice-start").addEventListener("click", startVoice);
$("#voice-again").addEventListener("click", () => { journal.voice = null; startVoice(); });
$("#voice-stop").addEventListener("click", () => stopVoice(true));
$("#voice-remove").addEventListener("click", () => {
  journal.voice = null;
  journal.removeVoice = !!journal.editing?.voice;
  voiceUi("idle");
});
$("#write-cancel").addEventListener("click", () => { stopVoice(); loadJournal(); });

const toBase64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

$("#write-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (journal.rec) await stopVoice(true);
  const body = htmlToMarked($("#write-body"));
  const keepsVoice = journal.voice || (journal.editing?.voice && !journal.removeVoice);
  if (!body && !keepsVoice) {
    $("#write-error").textContent = "Write something, or record your voice, first.";
    $("#write-error").hidden = false;
    return;
  }
  $("#write-save").disabled = true;
  $("#write-save").textContent = "Saving…";
  try {
    const entry = { body, era_id: $("#write-era").value || null, shared_with_historian: $("#write-share").checked, journal_prompt_id: journal.prompt?.id || null };
    if (journal.voice) entry.voice = { base64: await toBase64(journal.voice), content_type: journal.voice.type };
    const saved = journal.editing
      ? await S.api("PATCH", `/api/v1/journal/${journal.editing.id}`, { entry, remove_voice: journal.removeVoice || undefined })
      : await S.api("POST", "/api/v1/journal", { entry });
    journal.voice = null;
    await loadJournal(saved?.id);
  } catch (ex) {
    $("#write-error").textContent = `We couldn't save it: ${ex.message} Nothing is lost. Try again in a moment.`;
    $("#write-error").hidden = false;
  } finally {
    $("#write-save").disabled = false;
    $("#write-save").textContent = "Save in my journal";
  }
});

// ---------------------------------------------------------------- choosing a historian
// Choose up to three. When a historian you chose also chooses you, Sondage calls to confirm.

async function loadHistorians() {
  show("historians");
  const box = $("#hist-body");
  box.innerHTML = `<p class="small">Loading…</p>`;
  let d;
  try {
    d = await S.api("GET", "/api/v1/historians");
  } catch {
    box.innerHTML = `<p class="problem">We can't show the historians right now. Check that the internet is on.</p>`;
    return;
  }
  if (d.matched) {
    $("#hist-title").textContent = "Your historian";
    box.innerHTML = `<p class="big">${esc(d.matched.name)} is your historian. They will help you tell your story and do your interview.</p>${histCard(d.matched, { mine: true })}`;
    return;
  }
  $("#hist-title").textContent = "Choose your historian";
  const chosen = d.historians.filter((h) => h.chosen).length;
  box.innerHTML = `
    <p class="big">A historian is the person who will talk with you and record your story. Read about each one, and choose up to ${d.max_choices} you'd like to talk with.</p>
    <p class="big">When one of them chooses you too, Sondage will call you to make sure. Then you're matched.</p>
    <p class="stepcount">You have chosen ${chosen} of ${d.max_choices}.</p>
    ${d.historians.map((h) => histCard(h, { full: chosen >= d.max_choices })).join("") || `<p class="empty">No historians are taking new people right now. Sondage will call you.</p>`}
    <details class="card about-me">
      <summary class="big">Tell historians about yourself</summary>
      <p class="small">Historians see only your first name, the decade you were born, your hometown and what you write here.</p>
      <form id="intro-form" class="form wide-form">
        <label>A few lines about you<textarea name="intro" rows="4">${esc(d.intro || "")}</textarea></label>
        <label>Languages you'd like to speak in<input name="languages" value="${esc(d.languages || "")}" placeholder="English, Spanish"></label>
        <div class="buttons"><button class="primary" type="submit">Save</button><span class="saved" id="intro-saved" hidden>✓ Saved</span></div>
      </form>
    </details>`;
}

function histCard(h, { full = false, mine = false } = {}) {
  const about = [["Speaks", h.languages], ["Knows about", h.regions], ["Interested in", h.specialties]]
    .filter(([, v]) => v?.length).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v.join(", "))}</dd>`).join("");
  const name = callName(h.name);
  return `
    <article class="card hist-card ${h.chosen ? "chosen" : ""}">
      ${h.wants_you ? `<p class="wants">${esc(name)} would like to work with you</p>` : ""}
      <h3>${esc(h.name)}</h3>
      ${h.headline ? `<p class="headline">${esc(h.headline)}</p>` : ""}
      ${h.bio ? `<p class="bio">${esc(h.bio)}</p>` : ""}
      ${about ? `<dl class="about">${about}</dl>` : ""}
      ${mine ? "" : h.chosen
        ? `<div class="buttons"><span class="chosen-mark">✓ You chose ${esc(name)}</span><button class="quiet" data-unchoose="${h.id}">Take back my choice</button></div>`
        : `<div class="buttons"><button class="primary" data-choose="${h.id}" ${full ? "disabled" : ""}>I'd like to talk with ${esc(name)}</button></div>`}
    </article>`;
}

$("#view-historians").addEventListener("click", async (ev) => {
  const t = ev.target.closest("button[data-choose], button[data-unchoose]");
  if (!t) return;
  t.disabled = true;
  try {
    const r = t.dataset.choose
      ? await S.api("POST", `/api/v1/historians/${t.dataset.choose}/choose`)
      : await S.api("DELETE", `/api/v1/historians/${t.dataset.unchoose}/choose`);
    if (r.mutual) alert("You both chose each other! Sondage will call you soon to make sure.");
  } catch (ex) {
    alert(ex.message);
  }
  loadHistorians();
});
$("#view-historians").addEventListener("submit", async (ev) => {
  if (ev.target.id !== "intro-form") return;
  ev.preventDefault();
  const f = new FormData(ev.target);
  await S.api("PATCH", "/api/v1/match_intro", { fellow: { match_intro: f.get("intro"), languages: f.get("languages") } });
  $("#intro-saved").hidden = false;
});

// ---------------------------------------------------------------- for an heir
// After Sondage confirms a Fellow's death, the family member they chose opens the
// recordings here: their own safety copy plus Sondage's rebuild the key on this computer.

let heirTimer = null;
async function loadHeirHome() {
  show("heir");
  clearTimeout(heirTimer);
  const box = $("#heir-body");
  let list, have;
  try {
    ({ inheritances: list } = await S.api("GET", "/api/v1/inheritances"));
    have = new Set((await S.inherit.keys()).map((k) => k.fellowId));
  } catch {
    box.innerHTML = `<p class="problem">We can't reach Sondage right now. Check that the internet is on.</p>`;
    return;
  }
  if (!list.length) {
    box.innerHTML = `<p class="big">Nothing yet. Sondage will email you when everything is ready.</p>`;
    return;
  }
  const vault = await S.vault.list().catch(() => []);
  const cards = [];
  let waiting = false;
  for (const c of list) {
    const first = c.fellow.name.split(" ")[0];
    if (have.has(c.fellow.id)) {
      cards.push(`<div class="card"><p class="label">${esc(c.fellow.name)}</p><p class="big">✓ You can open ${esc(first)}'s recordings on this computer.</p><button class="primary" data-go="vault">Open ${esc(first)}'s recordings</button></div>`);
      continue;
    }
    const st = await S.inherit.status(c.id).catch(() => null);
    if (st?.done) { return loadHeirHome(); }
    const asked = !!st && st.status === "pending";
    if (asked) waiting = true;
    const release = c.release_after ? new Date(c.release_after) : null;
    cards.push(`
      <div class="card">
        <p class="label">${esc(c.fellow.name)}</p>
        <p class="big">We're very sorry for your loss. ${esc(first)} chose you to keep their recordings.</p>
        <ol class="heir-steps">
          <li class="${vault.length ? "done" : ""}"><span class="mark"></span><span>Put ${esc(first)}'s recordings on this computer
            <span class="say">${vault.length ? `${vault.length} recording${vault.length === 1 ? "" : "s"} found.` : `Copy the "Sondage" folder from ${esc(first)}'s computer or a backup, then choose it here.`}</span>
            <span class="buttons"><button data-heir-folder>${vault.length ? "Choose a different folder" : "Choose the folder"}</button></span></span></li>
          <li class="${asked ? "done" : ""}"><span class="mark"></span><span>Ask for the key
            <span class="say">${asked ? "Asked." : "This sends you an email to confirm."}</span>
            ${asked ? "" : `<span class="buttons"><button class="primary" data-heir-ask="${c.id}">Ask for the key</button></span>`}</span></li>
          <li class="${st?.approvedByYou ? "done" : ""}"><span class="mark"></span><span>Click the button in your safety email
            <span class="say">${st?.approvedByYou ? "Done. Thank you." : `It's the email ${esc(first)} sent you, called "My Sondage safety copy".`}</span></span></li>
          <li class="${st?.sondageReleased ? "done" : ""}"><span class="mark"></span><span>Sondage gives its part
            <span class="say">${st?.sondageReleased ? "Done." : `After a short call with you${release && release > new Date() ? `, from ${esc(longDate(c.release_after))}` : ""}.`}</span></span></li>
        </ol>
        ${st?.problem ? `<p class="problem">${esc(st.problem)}</p>` : ""}
      </div>`);
  }
  box.innerHTML = cards.join("");
  if (waiting && !$("#view-heir").hidden) heirTimer = setTimeout(() => !$("#view-heir").hidden && loadHeirHome(), 5000);
}
$("#view-heir").addEventListener("click", async (ev) => {
  const t = ev.target.closest("button");
  if (!t) return;
  if (t.hasAttribute("data-heir-folder")) {
    await S.config.chooseVault();
    return loadHeirHome();
  }
  if (t.dataset.heirAsk) {
    t.disabled = true;
    try { await S.inherit.start(+t.dataset.heirAsk); } catch (ex) { alert(ex.message); }
    return loadHeirHome();
  }
});
