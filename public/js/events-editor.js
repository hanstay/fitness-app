// Repeatable "target events" editor shared by onboarding + profile.
// Each event is { name: string, date: string|null } — the same shape the
// generateProgram prompt and program.html read from athlete.events. Kept
// framework-free (plain DOM) to match the rest of the app.

/** Today's date on this device, as YYYY-MM-DD. */
export function localToday(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Past once its date is before today; mirrors isPastEvent in functions/src/lib/eventReconciliation.ts. */
export const isPastEvent = (event, today = localToday()) => !!event?.date && event.date < today;

/** Upcoming events first, then past ones, each in their given order. */
export function splitEvents(events, today = localToday()) {
  const all = events || [];
  return { upcoming: all.filter((e) => !isPastEvent(e, today)), past: all.filter((e) => isPastEvent(e, today)) };
}

export const PAST_EVENT_TAG = `<span class="pill past">Past event</span>`;

function eventRow(name = "", date = "") {
  const row = document.createElement("div");
  row.className = "event-row";
  row.style.cssText = "display:flex; gap:8px; align-items:center; margin-bottom:8px";

  const nameInput = document.createElement("input");
  nameInput.className = "input event-name";
  nameInput.type = "text";
  nameInput.placeholder = "Event name (e.g. Hyrox London)";
  nameInput.maxLength = 120;
  nameInput.value = name;
  nameInput.style.flex = "1";

  const dateInput = document.createElement("input");
  dateInput.className = "input event-date";
  dateInput.type = "date";
  dateInput.value = date || "";
  dateInput.style.cssText = "flex:0 0 auto; width:auto";

  const pastTag = document.createElement("span");
  pastTag.className = "pill past";
  pastTag.textContent = "Past event";
  pastTag.style.flex = "0 0 auto";
  const showPastTag = () => { pastTag.style.display = isPastEvent({ date: dateInput.value }) ? "" : "none"; };
  dateInput.addEventListener("change", showPastTag);
  showPastTag();

  const removeBtn = document.createElement("button");
  removeBtn.className = "btn secondary event-remove";
  removeBtn.type = "button";
  removeBtn.setAttribute("aria-label", "Remove event");
  removeBtn.textContent = "✕";
  removeBtn.style.flex = "0 0 auto";
  removeBtn.addEventListener("click", () => row.remove());

  row.append(nameInput, dateInput, pastTag, removeBtn);
  return row;
}

/**
 * Renders the repeatable editor into `container`, seeded with `initialEvents`
 * (array of { name, date }). Starts with one blank row when there are none.
 * Past events are listed below the upcoming ones, under "Past events".
 */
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
  upcoming.forEach((e) => list.appendChild(eventRow(e.name || "", e.date || "")));

  if (past.length) {
    const label = document.createElement("p");
    label.className = "hint";
    label.style.margin = "16px 0 8px";
    label.textContent = "Past events";
    const pastList = document.createElement("div");
    pastList.className = "event-list past-events";
    past.forEach((e) => pastList.appendChild(eventRow(e.name || "", e.date || "")));
    container.append(label, pastList);
  }
}

/** Reads the rows back out as [{ name, date }], dropping any row with no name. */
export function collectEvents(container) {
  const out = [];
  container.querySelectorAll(".event-row").forEach((row) => {
    const name = row.querySelector(".event-name").value.trim().slice(0, 120);
    const date = row.querySelector(".event-date").value || null; // YYYY-MM-DD
    if (name) out.push({ name, date });
  });
  return out;
}
