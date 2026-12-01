# Rearrange week

On the Program page, "Rearrange week" opens a bottom sheet listing the seven days. The user drags a session by its handle to another day, and the days in between shift along. "Save new order" sends the whole order in one `moveProgramDay` call, which rewrites the program doc. Fixed sessions are locked to their day. On a group plan only the leader sees the button.

## Sub-features

- `rw-open` opens the sheet (`dialog` named `Rearrange your week`).
- `rw-drag` moves a session with the pointer by dragging `.rw-handle`.
- `rw-keyboard` moves the focused handle a day with ArrowUp and ArrowDown.
- `rw-reset` undoes the unsaved changes (`#rearrangeReset`).
- `rw-save` persists the order via `moveProgramDay`, shows the toast `Saved your new week.`, and re-renders the strip.
- `rw-close` closes without saving (`✕`, `aria-label="Close without saving"`, or a backdrop tap).
- `rw-fixed` shows locked rows for fixed sessions (not seeded).

## How to get to it (user POV)

- Program tab, then the `⇄ Rearrange week` link under the week strip (`#rearrangeWeek`).

## Driving it with Playwright

Preconditions: baseline seed (the journey reseeds itself). Signed in. Functions emulator up (doctor's `moveProgramDay callable` line is OK).

- **Run the proven journey.** `node .claude/skills/verify-fitness-app/scripts/journey-rearrange-week.cjs`. Expect exit 0 and `JOURNEY PASSED`.
- **Open sheet.** `page.getByRole("button", { name: /Rearrange week/ }).click()`, then `getByRole("dialog", { name: "Rearrange your week" })` becomes visible.
- **Drag.** Mouse down on the centre of `#rearrangeList .rw-handle[data-slot="0"]`, move in 12 steps to 30px in from the left edge of `.rw-row[data-slot="2"]` at its vertical centre, mouse up. The sheet picks the drop slot by the nearest row's vertical centre. Expect `#rearrangeList .rw-text b` to read `Lower A | Rest | Upper A | Upper B | Lower B | Easy Run | Rest` and `#rearrangeSummary` to start with `3 days change`.
- **Save.** `getByRole("button", { name: "Save new order" })`. Expect the dialog to close and the text `Saved your new week.` to appear.
- **Side effect.** `lib.readDoc("users/verify-user-1/programs/verifyProgram1")`. Expect `weeklyStructure[].focus` in the new order, the session labelled `Upper A` to have `day: "Wednesday"`, and `weekEditedAt` to be set.
- **Persistence.** `page.reload()` + `openProgram(page)`. Expect the strip in the new order.
- **Keyboard (not yet scripted).** Focus `.rw-handle[data-slot="0"]` and press `ArrowDown` twice. Expect the same order as the drag.

## Gotchas

- A rest day stored as a `Rest` session holding a `Rest` placeholder exercise shows in the sheet as "Rest · 1 exercise", not "Rest day". `move-day.js` counts the placeholder as an exercise (seen in `03-sheet-after-drag.png`). This looks like an app bug. Do not assert "Rest day" on the seed until it is fixed.
- `page.mouse` drags send pointer events, and the list uses `setPointerCapture`. `locator.dragTo()` uses HTML5 drag events instead, which this sheet ignores. Use the mouse.
- The journey mutates the program. Reseed (`reseed.cjs`, or just rerun the journey) before another feature run.
- The button shows only when the plan's `weeklyStructure` is non-empty and every day names a weekday. A plan with "Day 1" names gets no button. That is expected, not a failure.
