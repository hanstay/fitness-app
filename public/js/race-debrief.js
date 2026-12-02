// debrief.html: the race debrief check-in (three taps and an optional box),
// then the coach's written debrief. js/after-race-view.js decides what shows.
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-functions.js";
import { functions } from "./firebase-init.js";
import { requireOnboarded } from "./auth-guard.js";
import { bindMessages } from "./ui-messages.js";
import { loadAfterRace, timeZone } from "./after-race.js";
import {
  OUTCOMES, BODY, NEXT, eventDates, datesWithYear, formatFinishTime, debriefFields, debriefAnswers, debriefSections, debriefPageState, debriefLinks, basedOnLine, debriefSaveFailure, debriefWriteFailure, failureMessage,
} from "./after-race-view.js";

const session = await requireOnboarded();
if (!session) throw new Error("redirecting");

const { showError, showSuccess, clearMessages } = bindMessages();
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const body = document.getElementById("debriefBody");
const sub = document.getElementById("debriefSub");
const params = () => new URLSearchParams(location.search);
const GENERATE_TIMEOUT_MS = 130000;

const choices = (name, options, picked) => options.map((o) =>
  `<label><input type="radio" name="${name}" value="${o.value}"${o.value === picked ? " checked" : ""}><span>${esc(o.label)}</span></label>`).join("");

const linksHtml = (state) => `<div class="btn-row">${debriefLinks(state).map((l) =>
  `<a class="btn secondary grow" href="${esc(l.href)}">${esc(l.label)}</a>`).join("")}</div>`;
const goToday = linksHtml(null);

function renderNone() {
  sub.textContent = "Nothing to debrief";
  body.innerHTML = `<section><p class="muted" style="margin:0">There's no race to debrief right now.</p>${goToday}</section>`;
}

function renderDidNotRace() {
  body.innerHTML = `<section>
    <h2><span class="dot"></span>Didn't race</h2>
    <p class="small" style="margin:0">No debrief for this one. Your plan carries on from here.</p>
    ${goToday}
    <a class="skip-link" href="debrief.html?edit=1">Change your answers</a>
  </section>`;
}

function renderForm(view, { event, answers }) {
  const editing = answers != null;
  const outcome = answers?.outcome ?? (params().get("outcome") === "didNotRace" ? "didNotRace" : null);
  const nextHint = view.role === "member"
    ? `<p class="hint">${esc(view.leaderName)} sets the group's next event. We'll pass your pick on.</p>` : "";
  body.innerHTML = `<form id="debriefForm" novalidate><section>
    <fieldset class="choice-group">
      <legend>How did it go?</legend>
      <div class="chips">${choices("outcome", OUTCOMES, outcome)}</div>
    </fieldset>
    <div class="field" id="finishField">
      <label for="finishTime">Finish time <span class="muted">(optional)</span></label>
      <input class="input" id="finishTime" type="text" inputmode="text" autocomplete="off" placeholder="1:45"
        value="${esc(formatFinishTime(answers?.finishTimeMinutes) ?? "")}" aria-describedby="finishHint">
      <p class="hint" id="finishHint">Hours and minutes, like 1:45.</p>
    </div>
    <div class="field" id="heldBackField">
      <label for="heldBack">Anything that held you back or felt hard? <span class="muted">(optional)</span></label>
      <textarea class="input" id="heldBack" maxlength="500" aria-describedby="heldBackHint">${esc(answers?.heldBack ?? "")}</textarea>
      <p class="hint" id="heldBackHint">Leave it blank and the coach works it out from your race data.</p>
    </div>
    <fieldset class="choice-group">
      <legend>How's your body today?</legend>
      <div class="seg">${choices("body", BODY, answers?.body)}</div>
    </fieldset>
    <fieldset class="choice-group" style="margin-bottom:0">
      <legend>What's next?</legend>
      <div class="chips">${choices("next", NEXT, answers?.next)}</div>
    </fieldset>
    ${nextHint}
    <p class="error-msg" id="formError" role="alert" hidden style="margin:16px 0 0"></p>
    <button class="btn full waiting" id="saveDebrief" type="submit" disabled style="margin-top:18px">Save debrief</button>
    ${editing ? "" : `<button class="link-btn skip-link" id="skipDebrief" type="button" style="margin:6px auto 0">Skip</button>`}
  </section></form>`;

  const form = document.getElementById("debriefForm");
  const saveBtn = document.getElementById("saveDebrief");
  const formError = document.getElementById("formError");
  const field = (name) => form.elements.namedItem(name);
  const values = () => ({
    outcome: field("outcome").value,
    finishTime: field("finishTime").value,
    heldBack: field("heldBack").value,
    body: field("body").value,
    next: field("next").value,
  });
  const update = () => {
    const fields = debriefFields(field("outcome").value || undefined);
    document.getElementById("finishField").hidden = !fields.finishTime;
    document.getElementById("heldBackField").hidden = !fields.heldBack;
    const { ready } = debriefAnswers({ ...values(), finishTime: "" });
    saveBtn.disabled = !ready;
    saveBtn.classList.toggle("waiting", !ready);
  };
  form.addEventListener("change", update);
  field("finishTime").addEventListener("input", () => { formError.hidden = true; });
  update();

  const busy = (btn, label) => {
    saveBtn.disabled = true;
    const skip = document.getElementById("skipDebrief");
    if (skip) skip.disabled = true;
    btn.classList.add("busy");
    btn.innerHTML = `<span class="spinner"></span> ${label}`;
    return () => {
      btn.classList.remove("busy");
      btn.textContent = btn === saveBtn ? "Save debrief" : "Skip";
      if (skip) skip.disabled = false;
      update();
    };
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (saveBtn.disabled) return;
    clearMessages();
    const result = debriefAnswers(values());
    if (result.error) {
      formError.textContent = result.error;
      formError.hidden = false;
      field("finishTime").focus();
      return;
    }
    if (!result.ready) return;
    const done = busy(saveBtn, "Saving…");
    try {
      await httpsCallable(functions, "saveRaceDebrief")({ eventKey: event.key, answers: result.answers, timeZone: timeZone() });
      history.replaceState(null, "", "debrief.html");
      await load();
    } catch (err) {
      await afterSaveError(err, done);
    }
  });

  document.getElementById("skipDebrief")?.addEventListener("click", async (e) => {
    clearMessages();
    const done = busy(e.currentTarget, "Skipping…");
    try {
      await httpsCallable(functions, "saveRaceDebrief")({ eventKey: event.key, skip: true, timeZone: timeZone() });
      location.href = "dashboard.html";
    } catch (err) {
      done();
      showError(failureMessage(err));
    }
  });
}

// The answers are saved before the recovery week is changed, so a plan update
// running at the same time leaves them saved, with the week as it was.
async function afterSaveError(err, done) {
  const view = await loadAfterRace().catch(() => null);
  const failure = debriefSaveFailure(err);
  if (failure.saved && view?.debrief) {
    history.replaceState(null, "", "debrief.html");
    render(view);
    showSuccess("Saved your answers. Your plan is being updated right now, so your recovery week stays as it is for now.", { autoDismissMs: 0 });
    return;
  }
  done();
  showError(failure.message);
}

async function renderRead({ event, past }, failures = 0) {
  body.innerHTML = `<section><div class="state-box" role="status" aria-live="polite"><span class="spinner lg"></span><p style="margin-top:12px">Writing your debrief…</p></div></section>`;
  try {
    const { data } = await httpsCallable(functions, "generateRaceDebrief", { timeout: GENERATE_TIMEOUT_MS })({ eventKey: event.key, timeZone: timeZone() });
    body.innerHTML = `<section>
      <h2><span class="dot"></span>${esc(event.name)}</h2>
      ${debriefSections(data, { past }).map((s) => `<div class="debrief-part"><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></div>`).join("")}
    </section>
    ${basedOnLine(data.basedOn) ? `<p class="muted small">${esc(basedOnLine(data.basedOn))}</p>` : ""}
    ${past ? "" : `<a class="skip-link" href="debrief.html?edit=1">Change your answers</a>`}
    ${linksHtml({ past })}`;
  } catch (err) {
    console.error("[debrief] couldn't write the debrief", err);
    const failure = debriefWriteFailure(failures + 1);
    body.innerHTML = `<section><div class="state-box">
      <p>${esc(failure.message)}</p>
      ${failure.canRetry ? `<button class="btn secondary" type="button" id="retryDebrief">Try again</button>` : ""}
    </div></section>`;
    document.getElementById("retryDebrief")?.addEventListener("click", () => renderRead({ event, past }, failures + 1));
  }
}

function render(view) {
  const state = debriefPageState(view, params().get("event"), { edit: params().has("edit") });
  if (state.mode === "none") return renderNone();
  sub.textContent = `${state.event.name} · ${state.past ? datesWithYear(state.event) : eventDates(state.event)}`;
  if (state.mode === "didNotRace") return renderDidNotRace();
  if (state.mode === "read") return renderRead(state);
  return renderForm(view, state);
}

async function load() {
  try {
    render(await loadAfterRace());
  } catch (err) {
    console.error("[debrief] failed to load", err);
    sub.textContent = "Couldn't load your debrief.";
    body.innerHTML = `<section><div class="state-box">
      <p>Something went wrong loading your debrief.</p>
      <button class="btn secondary" type="button" onclick="location.reload()">Retry</button>
    </div></section>`;
  }
}

await load();
