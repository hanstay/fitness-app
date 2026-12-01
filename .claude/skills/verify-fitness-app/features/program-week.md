# Program: this week

The Program page shows the current plan's title, roadmap phases and a seven-day week strip. Tapping a day shows that day's exercises. The page opens on today, or on the first training day if today is not in the week.

## Sub-features

- `program-header` shows the title, goal summary, days/week and split badges.
- `program-week-strip` has one `.day-cell` per day, rest days dimmed, today outlined.
- `program-day-detail` lists the selected day's exercise cards (`.ex-card`), or says "Rest day".
- `program-advice-link` links to Trainer's advice.

## How to get to it (user POV)

- Tap the `Program` tab in the bottom bar (`nav[aria-label=Main]`).
- From Today, tap "See today's session" (`program.html#today`).

## Driving it with Playwright

Preconditions: baseline seed. Signed in.

- **Open.** `openProgram(page)` goes to `/program.html`, waits for `#weekStrip .day-cell` and returns `[{day:"MON", focus:"Upper A"}, ...]`. Expect 7 entries in seed order.
- **Header.** Expect `#pageTitle` to read `Verify Strength Block` and `#pageSub` to contain `5 days/week`.
- **Pick a day.** Click `#weekStrip .day-cell[data-i="3"]`. Expect the `#dayDetail h3` to start with `Thursday` and `#dayDetail .ex-card .name` to list `Overhead Press` and `Weighted Pull-up`.
- **Rest day.** Click `data-i="2"`. Expect `#dayDetail` to contain `Rest day — no exercises scheduled.`
- **Proof.** `capture(page, "program-week")`. The launch evidence folder `*-launch-ready/` already holds one.

## Gotchas

- The selected day on load depends on today's weekday, so assert on the day you clicked, not on the initial selection.
- "Not right?" on an exercise opens swap and note sheets. Swap suggestions call Claude and fail locally. Adding a note is model-free.
- An error while loading shows "Couldn't load your program." in `#pageSub`. Check for it when the strip never appears.
