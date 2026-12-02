// What the race debrief screens show for a getAfterRace result. Pure: no DOM,
// no Firebase, so functions/test/afterRaceView.test.ts can run it.

export const OUTCOMES = [
  { value: "better", label: "Better than hoped" },
  { value: "asHoped", label: "About right" },
  { value: "tougher", label: "Tougher than hoped" },
  { value: "didNotFinish", label: "Didn't finish" },
  { value: "didNotRace", label: "Didn't race" },
];
export const BODY = [
  { value: "fresh", label: "Fresh" },
  { value: "sore", label: "Sore, normal" },
  { value: "hurts", label: "Something hurts" },
];
export const NEXT = [
  { value: "anotherEvent", label: "Another event" },
  { value: "keepFit", label: "Keep fit, no event" },
  { value: "takeBreak", label: "Take a break" },
];
const PICKS = [
  { key: "anotherEvent", label: "Another event" },
  { key: "keepFit", label: "Keep fit" },
  { key: "takeBreak", label: "Take a break" },
];

const HELD_BACK_MAX = 500;
const FINISH_MAX_MINUTES = 7 * 24 * 60;
const DAY_MS = 86400000;

const utcDate = (iso) => new Date(`${iso}T00:00:00Z`);
const parts = (iso, options) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" })
  .formatToParts(utcDate(iso)).reduce((out, p) => ({ ...out, [p.type]: p.value }), {});

export function shortDate(iso, { weekday = false } = {}) {
  const p = parts(iso, { day: "numeric", month: "short", ...(weekday ? { weekday: "short" } : {}) });
  return [weekday ? p.weekday : null, p.day, p.month].filter(Boolean).join(" ");
}

export function eventDates({ date, endDate }, { weekday = false } = {}) {
  if (!endDate || endDate === date) return shortDate(date, { weekday });
  const start = parts(date, { day: "numeric", month: "short" });
  const end = parts(endDate, { day: "numeric", month: "short" });
  return start.month === end.month ? `${start.day} – ${end.day} ${end.month}` : `${shortDate(date)} – ${shortDate(endDate)}`;
}

export function datesWithYear({ date, endDate }) {
  const start = parts(date, { day: "numeric", month: "short", year: "numeric" });
  if (!endDate || endDate === date) return `${start.day} ${start.month} ${start.year}`;
  const end = parts(endDate, { day: "numeric", month: "short", year: "numeric" });
  const to = `${end.day} ${end.month} ${end.year}`;
  if (start.year !== end.year) return `${start.day} ${start.month} ${start.year} – ${to}`;
  return start.month === end.month ? `${start.day} – ${to}` : `${start.day} ${start.month} – ${to}`;
}

const addDays = (iso, days) => new Date(utcDate(iso).getTime() + days * DAY_MS).toISOString().slice(0, 10);

const joinAnd = (items) => items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items.join("");
const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

export function basedOnLine(basedOn) {
  return basedOn?.length ? `Based on: ${basedOn.map(lower).join(", ")}` : null;
}

const SERVER_FAULT_CODES = new Set(["internal", "unavailable", "unknown", "deadline-exceeded"]);
const PLAIN_FAILURE = "Something went wrong. Try again in a moment.";
const ANSWERS_SAVED = "Your answers are saved";

export function failureMessage(err, fallback = PLAIN_FAILURE) {
  const code = String(err?.code ?? "").replace(/^functions\//, "");
  return err?.message && !SERVER_FAULT_CODES.has(code) ? err.message : fallback;
}

export function goalSaveFailure(err) {
  const message = failureMessage(err, "Couldn't save your next goal. Try again in a minute.");
  return { message, saved: err?.code === "functions/failed-precondition" && message.includes("Your goal is saved") };
}

export function debriefSaveFailure(err) {
  const message = failureMessage(err);
  return { message, saved: err?.code === "functions/failed-precondition" && message.includes(ANSWERS_SAVED) };
}

export function debriefWriteFailure(failures) {
  return failures < 2
    ? { message: "Your answers are saved. The debrief couldn't be written just now.", canRetry: true }
    : { message: "The debrief couldn't be written. Your answers are saved; try again later.", canRetry: false };
}

export function formatFinishTime(minutes) {
  if (minutes == null) return null;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Minutes from "1:45", "1:45:20" or "95"; null when blank, NaN when unreadable. */
export function parseFinishTime(text) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  const match = /^(\d+)(?::([0-5]\d)(?::([0-5]\d))?)?$/.exec(t);
  if (!match) return NaN;
  const [, first, mins, secs] = match;
  const minutes = mins == null ? Number(first) : Number(first) * 60 + Number(mins) + Math.round(Number(secs ?? 0) / 60);
  return minutes >= 1 && minutes <= FINISH_MAX_MINUTES ? minutes : NaN;
}

export function debriefFields(outcome) {
  return { finishTime: outcome !== "didNotRace" && outcome !== "didNotFinish", heldBack: outcome !== "didNotRace" };
}

/** The saveRaceDebrief answers from the form's values, once the three taps are made. */
export function debriefAnswers({ outcome, finishTime, heldBack, body, next }) {
  if (!outcome || !body || !next) return { ready: false };
  const fields = debriefFields(outcome);
  const finishTimeMinutes = fields.finishTime ? parseFinishTime(finishTime) : null;
  if (Number.isNaN(finishTimeMinutes)) return { ready: false, error: "Write the time like 1:45 or 1:45:20." };
  const text = fields.heldBack ? String(heldBack ?? "").trim().slice(0, HELD_BACK_MAX) : "";
  return { ready: true, answers: { outcome, finishTimeMinutes, heldBack: text || null, body, next } };
}

function bannerCard(event, banner) {
  const when = eventDates(event, { weekday: true });
  if (banner.kind === "done") {
    const sources = banner.sources || [];
    return {
      kind: "done",
      title: `${event.name} done`,
      meta: [when, sources.length ? `${joinAnd(sources.map(lower))} logged` : null].filter(Boolean).join(" · "),
      actions: [{ label: "Do your race debrief", href: "debrief.html", primary: true }],
    };
  }
  return {
    kind: "howDidItGo",
    title: `How did ${event.name} go?`,
    meta: when,
    actions: [
      { label: "Do your debrief", href: "debrief.html", primary: true },
      { label: "Didn't race", href: "debrief.html?outcome=didNotRace", primary: false },
    ],
  };
}

function nextGoalCard(view) {
  const { event, role, nextGoal, recoveryEnd, leaderName } = view;
  if (role === "member") {
    if (!nextGoal?.waiting) return null;
    const pick = PICKS.find((p) => p.key === nextGoal.myPick);
    return {
      kind: "waiting",
      title: `Waiting on ${leaderName} for the next goal`,
      text: `${pick ? `You told us "${pick.label}". ` : ""}Until ${leaderName} picks one, keep to your recovery week.`,
    };
  }
  if (!nextGoal?.show) return null;
  const isLeader = role === "leader";
  const recovery = recoveryEnd ? `${isLeader ? "Your group is" : "You're"} on a recovery week until ${shortDate(recoveryEnd)}. ` : "";
  const picks = isLeader && nextGoal.picks
    ? `Group picks: ${[
      ...PICKS.map((p) => `${p.label} (${nextGoal.picks[p.key] ?? 0})`),
      ...(nextGoal.picks.noAnswer ? [`no answer yet (${nextGoal.picks.noAnswer})`] : []),
    ].join(", ")}`
    : null;
  return {
    kind: "set",
    title: isLeader ? "Set the group's next goal" : "Set your next goal",
    text: `${event.name} is done. ${recovery}Choose what the next block trains for.`,
    picks,
    eventKey: event.key,
    minDate: addDays(view.today, 1),
  };
}

/** The Today/Program banner and next-goal card, or null for each that doesn't show. */
export function afterRaceCards(view) {
  if (!view?.event) return { banner: null, nextGoal: null };
  return {
    banner: view.banner ? bannerCard(view.event, view.banner) : null,
    nextGoal: nextGoalCard(view),
  };
}

export const WRITE_DAYS = 60;
const READ_CAP_DAYS = 21;
const READ_FALLBACK_DAYS = 7;

export function debriefCard(view, { read = false } = {}) {
  const { event, banner, debrief, recoveryEnd, today } = view ?? {};
  if (!event || banner || debrief?.status !== "answered") return null;
  const lastDay = event.endDate ?? event.date;
  if (!debrief.sections) {
    return today <= addDays(lastDay, WRITE_DAYS)
      ? { kind: "write", text: "Your race debrief is ready to write", href: "debrief.html" }
      : null;
  }
  if (!read) return null;
  const cap = addDays(lastDay, READ_CAP_DAYS);
  const readUntil = recoveryEnd ? (recoveryEnd < cap ? recoveryEnd : cap) : addDays(lastDay, READ_FALLBACK_DAYS);
  return today <= readUntil ? { kind: "read", text: "Read your race debrief", href: "debrief.html" } : null;
}

export function debriefSections({ sections, nextLine }, { past = false } = {}) {
  return [
    { title: "Result", text: sections.result },
    { title: "What went well", text: sections.wentWell },
    { title: "What limited you", text: sections.limitedYou },
    { title: "Lead-up", text: sections.leadUp },
    { title: "Next", text: past ? null : nextLine },
  ].filter((s) => s.text);
}

/** What debrief.html shows: the form, the written debrief, or nothing to do. */
export function debriefPageState(view, requestedKey, { edit = false } = {}) {
  const event = view?.event;
  if (requestedKey && requestedKey !== event?.key) {
    const past = (view?.pastDebriefs || []).find((d) => d.eventKey === requestedKey && d.status === "answered");
    return past
      ? { mode: "read", event: { key: past.eventKey, name: past.name, date: past.date, endDate: past.endDate ?? null }, past: true }
      : { mode: "none" };
  }
  if (!event) return { mode: "none" };
  const status = view.debrief?.status;
  if (edit && (status === "answered" || status === "didNotRace")) return { mode: "form", event, answers: view.debrief.answers };
  if (status === "answered") return { mode: "read", event };
  if (status === "didNotRace") return { mode: "didNotRace", event };
  return { mode: "form", event, answers: null };
}

const TODAY_LINK = { label: "Go to Today", href: "dashboard.html" };

/** The links under a debrief: a past one, opened from Profile, also leads back there. */
export function debriefLinks(state) {
  return state?.past ? [{ label: "Back to past events", href: "profile.html#pastEvents" }, TODAY_LINK] : [TODAY_LINK];
}

const nameKey = (name) => String(name ?? "").trim().toLowerCase();
const EVENT_ID = /^(?:\d{4}-\d{2}-\d{2}_[0-9a-f]{10}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const eventIdOf = (event) => typeof event?.id === "string" && EVENT_ID.test(event.id) ? event.id : null;

/** An event's answered debrief from getAfterRace's pastDebriefs: by the event's id, else by name and date. */
export function pastResultFor(event, pastDebriefs) {
  const answered = (pastDebriefs || []).filter((d) => d.status === "answered");
  const id = eventIdOf(event);
  const date = event.date || event.endDate;
  const found = (id && answered.find((d) => d.eventKey === id))
    || answered.find((d) => d.date === date && nameKey(d.name) === nameKey(event.name));
  return found ? { finish: formatFinishTime(found.finishTimeMinutes), href: `debrief.html?event=${encodeURIComponent(found.eventKey)}` } : null;
}

export const nextGoalPastEvents = (p) => (p || []).filter((d) => d.status === "answered").slice(0, 5);

export function pastEventLine(debrief) {
  return [debrief.name, shortDate(debrief.date), formatFinishTime(debrief.finishTimeMinutes)].filter(Boolean).join(" · ");
}

const LISTED_RACES = 50;
const LISTED_STATUSES = new Set(["answered", "didNotRace"]);
const debriefHref = (key) => `debrief.html?event=${encodeURIComponent(key)}`;
const matchKey = (date, name) => `${date}|${nameKey(name)}`;

const shownEvent = (e) => ({ name: e.name, date: e.date ?? e.endDate, endDate: e.endDate ?? null });

function debriefRow(d, event, eventIndex, shown = d) {
  const answered = d.status === "answered";
  return {
    date: shown.date,
    row: {
      name: shown.name,
      dates: datesWithYear(shown),
      finish: answered ? formatFinishTime(d.finishTimeMinutes ?? event?.finishTimeMinutes) : null,
      label: answered ? null : "Didn't race",
      href: answered ? debriefHref(d.eventKey) : null,
      eventIndex,
    },
  };
}

function eventRow(e, eventIndex) {
  const shown = shownEvent(e);
  return {
    date: shown.date,
    row: {
      name: shown.name,
      dates: datesWithYear(shown),
      finish: formatFinishTime(e.finishTimeMinutes),
      label: null,
      href: null,
      eventIndex,
    },
  };
}

/**
 * Profile's Past events: listed debriefs plus the profile's past events, one row per race,
 * newest first. A debrief pairs with the event whose id is its key, else with an event of the
 * same name and date. `eventIndex` is the row's place in `pastEvents`, or null for a debrief only.
 */
export function pastEventRows(view, pastEvents) {
  const debriefs = (view?.pastDebriefs || []).filter((d) => LISTED_STATUSES.has(d.status));
  const events = (pastEvents || []).map((e, index) => ({ e, index })).filter(({ e }) => e?.date ?? e?.endDate);
  const taken = new Set();
  const pair = (d, matches) => {
    const item = events.find(({ e, index }) => !taken.has(index) && matches(e));
    if (item) taken.add(item.index);
    return [d, item];
  };
  const paired = (list) => new Map(list.filter(([, item]) => item));
  const byId = paired(debriefs.map((d) => pair(d, (e) => eventIdOf(e) === d.eventKey)));
  const byName = paired(debriefs.filter((d) => !byId.has(d))
    .map((d) => pair(d, (e) => matchKey(e.date ?? e.endDate, e.name) === matchKey(d.date, d.name))));
  const fromDebriefs = debriefs.map((d) => {
    const own = byId.get(d);
    if (own) return debriefRow(d, own.e, own.index, shownEvent(own.e));
    const named = byName.get(d);
    return named ? debriefRow(d, named.e, named.index) : debriefRow(d, null, null);
  });
  const fromEvents = events.filter(({ index }) => !taken.has(index)).map(({ e, index }) => eventRow(e, index));
  const all = [...fromDebriefs, ...fromEvents];
  if (!all.length) return null;
  const rows = all.sort((a, b) => b.date.localeCompare(a.date)).map((r) => r.row);
  return { rows, note: view?.moreDebriefs ? `Showing debriefs for your ${LISTED_RACES} most recent races.` : null };
}
