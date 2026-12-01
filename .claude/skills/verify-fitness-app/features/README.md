# Fitness app verification map

This is the maintained source for verifying what a user can do in the web app (`public/`). Read it before driving the app, then use the matching feature file as the recipe. Harness: Playwright through `scripts/browser.cjs` (see ../SKILL.md).

## Baseline preconditions

- `node .claude/skills/verify-fitness-app/scripts/launch.cjs` printed `READY http://127.0.0.1:5000`.
- `node .claude/skills/verify-fitness-app/scripts/doctor.cjs` exits 0. Never drive an instance doctor does not call ours.
- The seed is in place: `verify@example.com` / `verify-pass-123` (uid `verify-user-1`), personal program `verifyProgram1`, week Mon Upper A, Tue Lower A, Wed Rest, Thu Upper B, Fri Lower B, Sat Easy Run, Sun Rest. Restore it with `reseed.cjs` after any mutating journey.

## Driving conventions

- Every page hides behind `body[data-auth=pending]`. Wait for `body[data-auth=ready]` or a rendered element, never a fixed delay.
- Prefer ids, then ARIA role and name, then visible text. Hosting uses `cleanUrls`, so `program.html` is served as `/program`. Match URLs with `/\/program(\.html)?$/`.
- The viewport is 430x932 (phone). Under 480px the week strip hides each day's focus text visually, but it stays in the DOM (`.day-cell .f`).
- Service workers are always blocked. Every run gets a fresh browser profile.

## Proof and skip reporting

- Capture the user action and the resulting state (`recorder(dir)` writes a screenshot and an ARIA snapshot per step).
- A mutation is proven by re-reading the Firestore doc (`lib.readDoc`) and by reloading the page, not by a toast.
- Record the entry point used in `result.json`. Report an entry point you did not drive as unverified, not as covered by another path.
- Anything that needs Claude, a Firestore trigger or intervals.icu is out of reach locally. Report it as skipped and give the reason (see each file's Gotchas).

## Features

| Feature | File | Status |
| --- | --- | --- |
| Sign in | [sign-in.md](./sign-in.md) | driven by every journey |
| Program: this week | [program-week.md](./program-week.md) | driven (launch smoke check) |
| Rearrange week | [rearrange-week.md](./rearrange-week.md) | **proven end to end** (`journey-rearrange-week.cjs`) |
| Today (dashboard) | [today.md](./today.md) | page load visited |
| Weekly check-in | [checkin.md](./checkin.md) | page load visited; note flow not yet driven |
