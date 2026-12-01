# Review checklist

Run on every PR. Mark each item as passed, failed or not applicable, with what was checked.

- [ ] Correct against the case list: each case holds, shown by a command or a test, not by reading alone.
- [ ] New tests fail when the fix is reverted (revert it and run them).
- [ ] Standing rules in `CLAUDE.md` hold: naming, copy, features work the same whatever the data source, short plain user text.
- [ ] Dates and times use the user's IANA time zone; no UTC "today"; unit tests pass under a far-off `TZ`.
- [ ] User-logged data is never discarded or replaced.
- [ ] Group and solo paths both checked.
- [ ] `firestore.rules` or `storage.rules` touched: rules tests updated and run.
- [ ] `functions/src/web` changed: `npm run build:web` run and `public/js/generated` committed.
- [ ] When `public/` assets change, `CACHE` is bumped in `public/sw.js` and new files that pages need offline are added to `ASSETS`.
- [ ] `npm run build`, `npm run lint`, `npm run typecheck:test` and the unit tests pass.
- [ ] Claims in the PR body and replies match what was actually run.
- [ ] No code comments added without a strong reason.
- [ ] Branch merges cleanly with main.
