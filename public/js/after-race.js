// The after-race cards on Today, Program and Check-in: the race banner or the
// debrief link, and the next-goal card (js/after-race-view.js decides what they say), plus
// Profile's Past events list and the debrief links on past events in the group events editor.
import { httpsCallable } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-functions.js";
import { functions } from "./firebase-init.js";
import { showToast } from "./ui-messages.js";
import { afterRaceCards, debriefCard, goalSaveFailure, nextGoalPastEvents, pastEventLine, pastResultFor, pastEventRows } from "./after-race-view.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export async function loadAfterRace() {
  const { data } = await httpsCallable(functions, "getAfterRace")({ timeZone: timeZone() });
  return data;
}

function bannerHtml(banner) {
  return `<section class="race-banner" aria-label="After your event">
    <p class="item-title">${banner.kind === "done" ? '<span aria-hidden="true">✓ </span>' : ""}${esc(banner.title)}</p>
    <p class="muted small" style="margin:0">${esc(banner.meta)}</p>
    <div class="btn-row">${banner.actions.map((a) =>
    `<a class="btn${a.primary ? "" : " secondary"} grow" href="${esc(a.href)}">${esc(a.label)}</a>`).join("")}</div>
  </section>`;
}

function debriefCardHtml(card) {
  return `<a class="item-card" href="${esc(card.href)}">
    <span class="item-info"><span class="item-title">${esc(card.text)}</span></span>
    <span class="item-val" aria-hidden="true">→</span></a>`;
}

function waitingHtml(card) {
  return `<section aria-label="Next goal">
    <h2><span class="dot"></span>${esc(card.title)}</h2>
    <p class="small" style="margin:0">${esc(card.text)}</p>
  </section>`;
}

function setGoalHtml(card, pastDebriefs) {
  const past = nextGoalPastEvents(pastDebriefs);
  return `<section id="nextGoal">
    <h2><span class="dot"></span>${esc(card.title)}</h2>
    <p class="small">${esc(card.text)}</p>
    ${card.picks ? `<p class="muted small">${esc(card.picks)}</p>` : ""}
    <form class="next-goal-form" novalidate>
      <div class="field">
        <label for="nextGoalName">Next event</label>
        <input class="input" id="nextGoalName" type="text" maxlength="120" autocomplete="off" placeholder="e.g. City 10K">
      </div>
      <div class="field">
        <label for="nextGoalDate">Date</label>
        <input class="input" id="nextGoalDate" type="date" min="${esc(card.minDate)}">
      </div>
      <p class="error-msg" id="nextGoalError" role="alert" hidden></p>
      <button class="btn full" type="submit">Save goal</button>
    </form>
    <button class="btn secondary full" id="nextGoalNoEvent" type="button" style="margin-top:10px">Train without an event</button>
    ${past.length ? `<p class="muted small" style="margin:16px 0 6px">Past events</p>
      ${past.map((d) => `<p class="small" style="margin:0 0 4px"><span aria-hidden="true">✓ </span>${esc(pastEventLine(d))}</p>`).join("")}` : ""}
  </section>`;
}

function bindSetGoal(container, card, rerender) {
  const form = container.querySelector(".next-goal-form");
  const nameInput = container.querySelector("#nextGoalName");
  const dateInput = container.querySelector("#nextGoalDate");
  const errorEl = container.querySelector("#nextGoalError");
  const noEventBtn = container.querySelector("#nextGoalNoEvent");
  const saveBtn = form.querySelector("button[type=submit]");
  const showError = (message) => { errorEl.textContent = message; errorEl.hidden = !message; };

  const save = async (btn, payload, done) => {
    if (btn.disabled) return;
    showError("");
    const label = btn.innerHTML;
    saveBtn.disabled = noEventBtn.disabled = true;
    btn.classList.add("busy");
    btn.innerHTML = '<span class="spinner"></span> Saving…';
    try {
      await httpsCallable(functions, "setNextGoal")({ eventKey: card.eventKey, timeZone: timeZone(), ...payload });
      showToast(done);
      await rerender();
    } catch (err) {
      const failure = goalSaveFailure(err);
      if (failure.saved) {
        await rerender();
        showToast(failure.message);
        return;
      }
      showError(failure.message);
      saveBtn.disabled = noEventBtn.disabled = false;
      btn.classList.remove("busy");
      btn.innerHTML = label;
    }
  };

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = nameInput.value.trim().slice(0, 120);
    const date = dateInput.value;
    if (!name || !date) return showError("Add the event's name and date.");
    if (date < card.minDate) return showError("Pick a date after today.");
    save(saveBtn, { choice: "event", event: { name, date } }, `Saved. Your next block trains for ${name}.`);
  });
  noEventBtn.addEventListener("click", () => save(noEventBtn, { choice: "noEvent" }, "Saved. Your next block keeps you fit, with no event."));
}

/**
 * Fills `container` with the banner (or debrief link) and next-goal card for the athlete's last
 * event, if any. `compact` (Program, Check-in) shows the goal card as a link to
 * the one on Today; `read` (Today) offers the written debrief. Errors leave the container
 * empty: the page works without it.
 */
export async function renderAfterRace(container, { compact = false, read = false } = {}) {
  const render = async () => {
    let view;
    try {
      view = await loadAfterRace();
    } catch (err) {
      console.error("[after-race] couldn't load", err);
      container.innerHTML = "";
      return null;
    }
    const { banner, nextGoal } = afterRaceCards(view);
    const goalHtml = !nextGoal ? ""
      : nextGoal.kind === "waiting" ? waitingHtml(nextGoal)
        : compact ? `<a class="item-card" href="dashboard.html#nextGoal">
            <span class="item-info"><span class="item-title">${esc(nextGoal.title)}</span><span class="item-meta">${esc(nextGoal.text)}</span></span>
            <span class="item-val" aria-hidden="true">→</span></a>`
          : setGoalHtml(nextGoal, view.pastDebriefs);
    const debrief = debriefCard(view, { read });
    const raceHtml = banner ? bannerHtml(banner) : debrief ? debriefCardHtml(debrief) : "";
    container.innerHTML = raceHtml + goalHtml;
    if (nextGoal?.kind === "set" && !compact) bindSetGoal(container, nextGoal, render);
    return view;
  };
  return render();
}

function pastEventRowHtml(row) {
  const meta = [row.dates, row.label].filter(Boolean).join(" · ");
  const info = `<span class="item-info"><span class="item-title">${esc(row.name)}</span><span class="item-meta">${esc(meta)}</span></span>`;
  const finish = row.finish ? `<span class="item-val">${esc(row.finish)}</span>` : "";
  const card = row.href
    ? `<a class="item-card" href="${esc(row.href)}">${info}${finish}<span class="item-val" aria-hidden="true">→</span></a>`
    : `<div class="item-card">${info}${finish}</div>`;
  const remove = row.eventIndex == null ? ""
    : `<button class="btn secondary event-remove" type="button" data-event-index="${row.eventIndex}" aria-label="Remove ${esc(row.name)}">✕</button>`;
  return `<div class="past-event-row">${card}${remove}</div>`;
}

/**
 * Fills `container` with Profile's Past events from a getAfterRace view (or null) and the
 * profile's past events, and returns whether there was anything to list. `onRemove` gets the
 * index in `pastEvents` of the row whose remove button was tapped.
 */
export function renderPastEvents(container, view, pastEvents, { onRemove } = {}) {
  const list = pastEventRows(view, pastEvents);
  container.innerHTML = list ? `<div class="past-event-rows">${list.rows.map(pastEventRowHtml).join("")}</div>
    ${list.note ? `<p class="muted small" style="margin:0">${esc(list.note)}</p>` : ""}` : "";
  container.querySelectorAll("[data-event-index]").forEach((btn) =>
    btn.addEventListener("click", () => onRemove?.(Number(btn.dataset.eventIndex))));
  return !!list;
}

/** Adds the finish time and a "See debrief" link under each past event in an events editor. */
export function showPastResults(editor, pastDebriefs) {
  editor.querySelectorAll(".past-events .event-row").forEach((row) => {
    const result = pastResultFor({
      id: row.keptFields.id,
      name: row.querySelector(".event-name").value,
      date: row.querySelector(".event-date").value || null,
      endDate: row.keptFields.endDate,
    }, pastDebriefs);
    if (!result) return;
    const line = document.createElement("p");
    line.className = "hint event-result";
    line.style.margin = "-4px 0 10px";
    line.innerHTML = `${result.finish ? `${esc(result.finish)} · ` : ""}<a href="${esc(result.href)}">See debrief</a>`;
    row.after(line);
  });
}
