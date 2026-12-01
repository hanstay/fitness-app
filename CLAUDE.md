# Fitness app: notes for agents

## Layout
- `functions/` default Cloud Functions codebase (Node 24, TypeScript). Source in `src/`, tests in `test/`.
- `functions-auth/` separate codebase (Node 22) holding the `seedNewUser` Auth trigger; plain JS, no build.
- `public/` static web app served by Firebase Hosting; `public/sw.js` is the service worker.
- `public/js/generated/` is built from `functions/src/web` with `npm run build:web` and committed. CI fails if it is stale.
- `firestore.rules`, `storage.rules`, `firebase.json` at the repo root.

## Commands
Run from `functions/` unless noted.
- Install: `npm ci --legacy-peer-deps` (a known peer conflict needs the flag).
- Build and typecheck: `npm run build`
- Lint: `npm run lint`
- Typecheck tests: `npm run typecheck:test`
- Unit tests: `npx vitest run --exclude "**/test/rules.test.ts" --exclude "**/*.integration.test.ts"`
- Time zone check: prefix the unit tests with `TZ=Pacific/Kiritimati` (CI also runs Asia/Singapore and Pacific/Pago_Pago).
- Rules tests: `npx firebase-tools emulators:exec --only firestore --project demo-ci "npx vitest run test/rules.test.ts"`
- Integration tests: `npx firebase-tools emulators:exec --only firestore --project demo-ci "npx vitest run --no-file-parallelism test/*.integration.test.ts"`
- Rebuild the browser bundle: `npm run build:web`, then `git diff -- ../public/js/generated` must be empty or committed.
- `functions-auth/`: `npm ci`, then `node -e "require('./index.js')"`.

## Deploy
Claude does not deploy production. Hand the repo owner this command to run:

`npx firebase-tools deploy --project fitness-app-47a06 --only hosting,functions:default --non-interactive`

Add `functions:auth` (deploy it first) only when `functions-auth/` changed, and `firestore:rules` only when rules changed. Storage rules and Firestore indexes are deployed only when `storage.rules` / `firestore.indexes.json` change (`--only storage`, `--only firestore:indexes`). When functions and hosting both change, deploy functions before hosting.

## Standing rules
- Code quality comes first.
- Branch names are short kebab-case: `claude/<what-changes>`.
- Every PR merges cleanly with main.
- No code comments unless essential; code should read on its own.
- App copy never accuses or blames the user.
- Features work the same whatever the data source; source-specific code stays in its importer.
- Never discard or replace user-logged data.
- Coach prompts diagnose the cause; user-facing text stays short and plain.
- Dates use the user's IANA time zone, never UTC "today".
- When `public/` assets change, bump `CACHE` in `public/sw.js` and add new files that pages in `ASSETS` need offline.

## Dev loop
- Order: edge-case list first; then Tests (failing), then Review; then Code, then Review; then Fix, then Review. A new test must fail when the fix is reverted.
- Bug fixes start from a reproduction: commit the failing test before the fix, so history shows it failing then passing.
- If two fixes resting on the same assumption fail review, write that assumption down and test it before a third fix.
- One agent per step, each followed by a review.
- At most 2 review rounds per step. A Sonnet step that fails review twice is redone on Opus; an Opus step that fails review twice goes to the repo owner with the open findings.
- Small, unstacked PRs.
- Label every factual claim in a reply or PR as measured, inferred or guess, and cite what was checked for measured ones.
- Models per step: planning, logic code changes and every review use Opus. Test writing, mechanical review fixes and small single-area changes (copy, styling, tooling) use Sonnet. Read-only lookups (repo search, logs, gh queries, running tests and reporting) use Haiku, which never edits code.

Reviewers run `docs/review-checklist.md` on every PR.
