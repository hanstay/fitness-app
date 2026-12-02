// Repeatable "target events" editor shared by onboarding + profile.
// Each event is { name: string, date: string|null } — the same shape the
// generateProgram prompt and program.html read from athlete.events. Kept
// framework-free (plain DOM) to match the rest of the app.

import { newEventId, storedEventId, withEventIds } from "./event-ids.js";

export function localToday(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function isPastEvent(event, today = localToday()) {
  const lastDay = event?.endDate ?? event?.date;
  return !!lastDay && lastDay < today;
}

export function splitEvents(events, today = localToday()) {
  const all = events || [];
  return { upcoming: all.filter((e) => !isPastEvent(e, today)), past: all.filter((e) => isPastEvent(e, today)) };
}

export const PAST_EVENT_TAG = `<span class="pill past">Past event</span>`;

const KEPT_FIELDS = ["id", "endDate", "finishTimeMinutes"];
const DAY_MS = 86400000;
const dayNumber = (isoDate) => Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS;

export function shiftEndDate(endDate, fromDate, toDate) {
  if (!endDate || !fromDate || !toDate) return null;
  const shifted = dayNumber(endDate) + dayNumber(toDate) - dayNumber(fromDate);
  return Number.isFinite(shifted) ? new Date(shifted * DAY_MS).toISOString().slice(0, 10) : null;
}

export function keptFieldsOf(event) {
  return Object.fromEntries(KEPT_FIELDS.filter((f) => event[f] != null).map((f) => [f, event[f]]));
}

export async function eventsWithIds(events) {
  try {
    return await withEventIds(events);
  } catch (err) {
    console.error("[events] couldn't assign event ids", err);
    return events || [];
  }
}

export async function eventsForEditing(events, today = localToday()) {
  return splitEvents(await eventsWithIds(events), today);
}

function eventRow(event = {}) {
  const row = document.createElement("div");
  row.className = "event-row";
  row.keptFields = keptFieldsOf(event);

  const nameInput = document.createElement("input");
  nameInput.className = "input event-name";
  nameInput.type = "text";
  nameInput.placeholder = "Event name (e.g. Hyrox London)";
  nameInput.maxLength = 120;
  nameInput.value = event.name || "";

  const dateInput = document.createElement("input");
  dateInput.className = "input event-date";
  dateInput.type = "date";
  dateInput.value = event.date || "";

  const pastTag = document.createElement("span");
  pastTag.className = "pill past";
  pastTag.textContent = "Past event";
  const showPastTag = () => {
    pastTag.style.display = isPastEvent({ ...row.keptFields, date: dateInput.value }) ? "" : "none";
  };
  let shownDate = dateInput.value;
  dateInput.addEventListener("change", () => {
    const endDate = shiftEndDate(row.keptFields.endDate, shownDate, dateInput.value);
    if (endDate) row.keptFields.endDate = endDate;
    else delete row.keptFields.endDate;
    shownDate = dateInput.value;
    showPastTag();
  });
  showPastTag();

  const removeBtn = document.createElement("button");
  removeBtn.className = "btn secondary event-remove";
  removeBtn.type = "button";
  removeBtn.setAttribute("aria-label", "Remove event");
  removeBtn.textContent = "✕";
  removeBtn.addEventListener("click", () => row.remove());

  row.append(nameInput, dateInput, pastTag, removeBtn);
  return row;
}

/** Starts with one blank row when there are no upcoming events. */
export function renderEventsEditor(container, initialEvents = []) {
  container.innerHTML = "";
  const { upcoming, past } = splitEvents(initialEvents);

  const list = document.createElement("div");
  list.className = "event-list";
  container.appendChild(list);

  const addBtn = document.createElement("button");
  addBtn.className = "btn secondary event-add";
  addBtn.type = "button";
  addBtn.textContent = "+ Add another event";
  addBtn.addEventListener("click", () => list.appendChild(eventRow()));
  container.appendChild(addBtn);

  if (upcoming.length === 0) list.appendChild(eventRow());
  upcoming.forEach((e) => list.appendChild(eventRow(e)));

  if (past.length) {
    const label = document.createElement("p");
    label.className = "hint";
    label.style.margin = "16px 0 8px";
    label.textContent = "Past events";
    const pastList = document.createElement("div");
    pastList.className = "event-list past-events";
    past.forEach((e) => pastList.appendChild(eventRow(e)));
    container.append(label, pastList);
  }
}

/** Drops any row with no name. */
export function collectEvents(container) {
  const out = [];
  container.querySelectorAll(".event-row").forEach((row) => {
    const name = row.querySelector(".event-name").value.trim().slice(0, 120);
    const date = row.querySelector(".event-date").value || null; // YYYY-MM-DD
    if (!name) return;
    row.keptFields.id = storedEventId(row.keptFields) ?? newEventId();
    const { endDate, ...kept } = row.keptFields;
    const endStillFits = endDate && (!date || endDate >= date);
    out.push({ name, date, ...kept, ...(endStillFits ? { endDate } : {}) });
  });
  return out;
}

/** What a save writes to athlete.events when past events are kept outside the editor. */
export function mergeEventsForSave(upcoming, keptPast) {
  return [...upcoming, ...keptPast];
}

export function removePastEvent(past, index) {
  return past.filter((_, i) => i !== index);
}
