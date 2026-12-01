# Today (dashboard)

The dashboard greets the user, shows targets (or "No targets yet"), a Today card with today's sessions from the current plan (or the next session on a rest day), the weekly check-in entry, and cards for the training program and meal plan.

## Sub-features

- `today-greeting`: `h1#greeting` reads `Hi <displayName>`.
- `today-card`: `#todayCard` heading `Today · <Weekday>`, the session label, up to 3 exercises, and a link to `program.html#today`.
- `today-plan-cards`: `#planCards` holds the Training program and Meal plan cards.
- `today-signout`: `#signOutBtn` returns to login.

## How to get to it (user POV)

- Signing in lands here. Later, tap the `Today` tab.

## Driving it with Playwright

Preconditions: baseline seed. Signed in.

- **Open.** `node .claude/skills/verify-fitness-app/scripts/visit.cjs dashboard.html --wait "#todayCard h2"`. Expect `VISIT OK`, and the ARIA snapshot to show heading `Today · <today>`.
- **Today matches the plan.** Compare the `#todayCard .item-title` text with the seed for today's weekday: Mon Upper A, Tue Lower A, Thu Upper B, Fri Lower B, Sat Easy Run. On Wed and Sun expect `Rest day` and `Next: ...`.
- **Link.** Click "See today's session" or "See your week". Expect `/program#today`.

## Gotchas

- The expected content depends on the machine's weekday. Compute it in the journey, never hardcode it.
- "Generate" on the plan cards calls `queueProgramGeneration`, and nothing processes the request locally (no Firestore triggers). The card then stays "generating". Do not drive it.
