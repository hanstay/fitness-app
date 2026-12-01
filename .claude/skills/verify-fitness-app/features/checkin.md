# Weekly check-in

The check-in page collects this week's inputs before a plan update. It covers Hevy CSV import, intervals.icu training load, questions about the logged data, "Something not right?" feedback notes, and the "Update my plan" button.

## Sub-features

- `checkin-load`: the page renders `h1` `Weekly check-in`, `#hevySection`, `#icuSection`, `#feedbackSection` / `#noteForm`, and `#regenSection`.
- `checkin-note-add`: a tag in `#noteTags` plus text in `#noteText`, then `#noteSaveBtn`, calls `addFeedbackNote`. The note appears in `#pendingNotes`.
- `checkin-note-remove` removes a waiting note (`removeFeedbackNote`).
- `checkin-hevy` imports a Hevy CSV (`#hevyFile`, parsed in the browser, then `saveHevySessions`).
- `checkin-questions` asks questions about the data (`getCheckinQuestions` / `answerCheckinQuestion`).
- `checkin-update` is `#regenBtn` "Update my plan" (`queueProgramGeneration`).

## How to get to it (user POV)

- The `Check-in` tab in the bottom bar.
- The Weekly check-in card on Today.

## Driving it with Playwright

Preconditions: baseline seed. Signed in.

- **Load.** `node .claude/skills/verify-fitness-app/scripts/visit.cjs checkin.html --wait "#regenSection"`. Expect `VISIT OK`, `result.json` `h1` `Weekly check-in`, and the ARIA snapshot to list the headings `Import Hevy training`, `Something not right?` and `Update your plan`. This one was driven during the skill's proof run.
- **Add a note (not yet scripted).** `page.getByRole("checkbox", { name: "Too hard" }).check()`, `page.fill("#noteText", "Squats felt heavy")`, then `page.click("#noteSaveBtn")`. Expect `#noteStatus` to confirm and the note to appear in `#pendingNotes`. Then `lib.readDoc` the new doc under `users/verify-user-1/feedbackNotes` (list it through the emulator REST API) and expect `status: "pending"`.
- **Hevy import (not yet scripted).** `page.setInputFiles("#hevyFile", <csv>)`. Expect `#hevyStatus` and `#hevyResults` to fill in, and `users/verify-user-1/strengthSessions` to gain docs.

## Gotchas

- `#regenBtn` starts disabled with the class `waiting`. Even when enabled, "Update my plan" only queues a request: generation needs a Firestore trigger and Claude, neither of which runs locally. Report it as skipped.
- intervals.icu sync and connect need real OAuth and network. The section shows the disconnected state (`#icuDisconnected`). Report it as skipped.
- The seed has no Hevy history, so the data questions may be empty. That is not a failure.
