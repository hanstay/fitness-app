---
name: verify-fitness-app
description: Start the fitness app (Hybrid Training Plan web app in public/, backed by Firebase emulators and the functions/ callables) locally with a seeded user and program, drive it like a user in a headless browser with Playwright, and save screenshots plus Firestore state as evidence. Use whenever you change public/ pages or JS, a callable the UI uses, or Firestore rules, and need to prove the change works in the real app rather than only in unit tests.
---

# Verify the fitness app

The web app has no frontend tests. This skill is how you prove a UI change: launch the real app against local emulators, drive it in Chromium, and save before/after screenshots and the Firestore documents behind them.

All commands run from the repo root. Scripts live in `.claude/skills/verify-fitness-app/scripts/` (shortened to `$S` below; on Windows type the full path). They are plain Node, so they work the same in bash, PowerShell and cmd.

## One-time setup

```
npm --prefix functions ci --legacy-peer-deps
npm --prefix .claude/skills/verify-fitness-app/scripts install
npx --prefix .claude/skills/verify-fitness-app/scripts playwright install chromium
```

You also need Java 11+ on PATH (the Firestore emulator) and network access to the npm registry the first time (`npx` fetches `firebase-tools@15.37.0`). Playwright is a dependency of this skill's own `scripts/package.json`, not of the app: the app has no browser tests to share it with. If `require("playwright")` already resolves (a global install), the skill-local install is optional.

## Launch

```
node $S/launch.cjs            # builds functions, starts emulators, seeds, smoke-tests
node $S/launch.cjs --no-build # skip `npm --prefix functions run build` when lib/ is current
```

What it does, in order:

1. Refuses if any port it needs is taken (4400, 4500, 5000, 5001, 8080, 9099, 9150, 9199, 9299, 9499) or a previous run of this skill is still up. It never stops a process it did not start.
2. Builds functions, then writes a scratch project in `.verify/run/`: a `firebase.json` with only auth, firestore, functions, hosting and storage (no Emulator UI), copies of the rules files, a junction to `public/`, and a functions shim that re-exports only the HTTP/callable functions from `functions/lib/index.js` plus a `verifyRunMarker` function that answers with this run's id.
3. Starts `npx firebase-tools@15.37.0 emulators:start` in its own process group, records the pid in `.verify/run/state.json`, logs to `.verify/run/emulators.log`.
4. Waits for "All emulators ready", then for the marker, then checks `moveProgramDay` answers `UNAUTHENTICATED` to an anonymous call.
5. Seeds (see below), then logs in as the seeded user in Chromium, opens `program.html` and requires 7 days in the week strip and a Rearrange week button.

Ready is the line `READY http://127.0.0.1:5000  user verify@example.com / verify-pass-123  evidence <dir>`. Any failure prints the emulator log tail and cleans up after itself. Firestore runs in memory, so every launch starts from an empty data dir.

Seed (`scripts/seed.cjs`, run by launch and by the journey): auth user `verify@example.com` / `verify-pass-123`, uid `verify-user-1`, onboarding complete; a personal program `users/verify-user-1/programs/verifyProgram1` with a 7-day week (Mon Upper A, Tue Lower A, Wed Rest, Thu Upper B, Fri Lower B, Sat Easy Run, Sun Rest); `state/summary.currentProgramId` pointing at it. No Claude call is needed for any page to render. Reset to it at any time with `node $S/reseed.cjs`.

### Why the project id is `fitness-app-47a06`, and why that is still safe

`public/js/firebase-init.js` hardcodes `projectId: "fitness-app-47a06"`, and the browser SDK builds callable URLs from it (`127.0.0.1:5001/fitness-app-47a06/...`). A `demo-*` emulator would 404 every callable. The skill reads the id from that file and uses it, and blocks production another way:

- The browser only reaches `127.0.0.1`/`localhost`, the Firebase SDK on www.gstatic.com and Google Fonts. Every other request (googleapis.com, cloudfunctions.net, anthropic.com, ...) is aborted and listed under `net.blocked` in the evidence. `firebase-init.js` connects to the emulators because the page is served from 127.0.0.1.
- The emulator process gets no credentials: `ANTHROPIC_API_KEY`, `FIREBASE_TOKEN`, `CLOUDSDK_*` and friends are removed, `GOOGLE_APPLICATION_CREDENTIALS` points at a file that does not exist (so no Application Default Credentials), and `XDG_CONFIG_HOME` points into `.verify/run`, so firebase-tools does not see your `firebase login`.
- The functions shim runs from `.verify/run/functions`, so `functions/.env` is never loaded. Without `ANTHROPIC_API_KEY`, `functions/src/lib/claude.ts` throws before any network call. Doctor confirms the runtime sees no key.
- Every admin SDK service the functions use (auth, firestore, storage) is emulated. firebase-tools warns that database, pubsub, apphosting and dataconnect "will affect production"; the functions use none of them, and without credentials such a call could not authenticate anyway.
- `seed.cjs` refuses unless `FIRESTORE_EMULATOR_HOST` and `FIREBASE_AUTH_EMULATOR_HOST` are set to loopback, and unless this skill's own run marker answers. Journeys and `visit.cjs` also refuse without the marker.

## Doctor

```
node $S/doctor.cjs
```

This is read-only. Run it first whenever something looks off. It checks that the recorded pid is alive, that the hub (4400) lists our emulators on our ports with no Emulator UI (a hand-started `firebase emulators:start` has the UI, so that tells the two apart), and that `verifyRunMarker` returns this run's id, the expected project id and `anthropicKey: false`. It also checks that the seeded auth user and active program exist, that hosting serves `program.html`, and that `moveProgramDay` is registered. Exit 0 with `DOCTOR: healthy, ours, seeded. Safe to drive.`, else exit 1 with the failing lines.

## Drive

Two ready-made drivers:

```
node $S/journey-rearrange-week.cjs [--headed] [--no-reseed]
node $S/visit.cjs <page.html> [--wait "<css>"] [--name <label>] [--anon] [--headed]
```

- `journey-rearrange-week.cjs` is the proven end-to-end journey: reseed, log in, open Program, drag Monday's session onto Wednesday, save, and check the sheet, the toast, the Firestore doc and the reloaded page.
- `visit.cjs` logs in (unless `--anon`), opens a page, waits for a selector (default `body[data-auth=ready]`), and saves a screenshot, an ARIA snapshot and `result.json` (title, h1, final URL, service worker state, errors). Use it for quick looks, e.g. `node $S/visit.cjs checkin.html --wait "#regenSection"`.

For a new journey, copy `journey-rearrange-week.cjs` and build on `scripts/browser.cjs`:

- `openApp({ headless })` returns `{ browser, context, page, net }` with service workers blocked and the network allowlist installed.
- `login(page)` signs in through `login.html` (`#email`, `#password`, `#submitBtn`), then waits for `/dashboard` and `body[data-auth=ready]`.
- `openProgram(page)` opens `program.html` and returns the week strip as `[{day, focus}]`.
- `recorder(dir)` returns `capture(page, label)`, which writes `NN-label.png` plus `NN-label.aria.yml`.
- `swState(page)` returns the service worker controller, registrations and Cache Storage keys.

`lib.cjs` provides `readDoc("users/verify-user-1/...")`, which reads a document from the Firestore emulator as admin (rules bypassed), and `evidenceDir(name)`.

Selector rules for this app: protected pages hide behind `body[data-auth=pending]` until auth resolves, so wait for `body[data-auth=ready]` or a rendered element, never a fixed delay. Prefer ids (the pages use them a lot), then ARIA roles and names (`getByRole("dialog", { name: "Rearrange your week" })`), then visible text. Per-feature recipes are in [features/README.md](features/README.md).

### Firebase SDK fallback (no gstatic)

The pages import Firebase JS SDK 11.1.0 from www.gstatic.com. `browser.cjs` first tries the real CDN. If that request fails once, it serves `functions/node_modules/firebase/firebase-*.js` (the v12 ESM build) for the rest of the session, rewriting its internal `firebasejs/<v>/` imports to the version the page asked for, so the app and auth/firestore/functions modules share one `firebase-app` instance. `net.sdkSource` in every `result.json` says `cdn` or `local-fallback`. On a normal network it is `cdn`. In a sandbox whose proxy blocks gstatic it is `local-fallback`, and the app runs on SDK v12, not 11.1.0. Treat an SDK-version-sensitive result from a fallback run as unconfirmed.

## Evidence

Every driver writes to `.verify/evidence/<YYYYMMDD-HHMMSS>-<name>/`. That directory is gitignored and cleanup never touches it. A journey folder holds:

- numbered `*.png` (full page) and `*.aria.yml` captured at each user step: before, the action in progress, after, and after a reload
- `firestore-before.json` and `firestore-after.json`: the documents the action should change, read straight from the emulator
- `result.json`: each check with PASS/FAIL and the observed value, plus `net` (SDK source, blocked hosts, failed requests, console and page errors)

Proof standards:

- Drive the real user path: click and drag in the page, and let the page call the real callable. Never write the expected end state to Firestore yourself. Only the seed writes directly.
- Check the side effect, not just the screen. A toast is not proof. Read the Firestore doc after the action, then reload the page and check it again.
- Service workers are blocked in every context, and each run uses a fresh browser profile, so stale caches from `public/sw.js` cannot fake a pass. Journeys assert `controller: false, registrations: 0`. If you need to test the service worker itself, that is a separate journey with `serviceWorkers: "allow"`, and its result does not count as feature proof.
- Report a failed precondition as a failure, with the reason. Do not weaken a check to make it pass.

## Cleanup

```
node $S/cleanup.cjs
```

Cleanup kills the process tree of the pid in `.verify/run/state.json` and nothing else. On Linux and macOS it sends SIGINT to the process group, then SIGKILL after 30s. On Windows it runs `taskkill /PID <pid> /T /F`. It never kills by process name. It then removes `.verify/run/` (scratch config, shim, logs), reports any port still answering without touching it, and lists the evidence it kept. Run it after every session, and after any failed launch that did not clean up after itself.

## Helpers

| Script | Use |
| --- | --- |
| `launch.cjs [--no-build]` | Start, seed, and smoke-check. Prints `READY ...` |
| `doctor.cjs` | Read-only check that the instance is ours, healthy and seeded |
| `reseed.cjs` | Reset the seeded user and program (overwrites them) |
| `seed.cjs` | The seed itself. Refuses unless the emulator host env vars are loopback and our marker answers. Use `reseed.cjs` |
| `journey-rearrange-week.cjs` | Proven end-to-end journey (UI + callable + Firestore) |
| `visit.cjs <page>` | Log in, open a page, capture it |
| `cleanup.cjs` | Stop what launch started, remove scratch, keep evidence |
| `browser.cjs`, `lib.cjs` | Building blocks for new journeys |

## Limits

- The ports are fixed by `firebase-init.js` (9099, 8080, 9199, 5001), so this cannot run next to your own emulators. Stop yours first. Two verification runs cannot share a machine either.
- Firestore-triggered and scheduled functions (`onProgramGenerationRequested`, `onMealPlanGenerationRequested`, `sweepStaleGenerations`) and the `functions-auth` codebase (`seedNewUser`) are not loaded. As a result, "Update my plan" and "Generate" queue a request that nothing processes, and accounts created through the sign-up form get no `users/{uid}` doc. Anything that needs Claude (program/meal generation, body-scan parsing, exercise-swap suggestions) fails with "ANTHROPIC_API_KEY is not configured". That is by design: never verify those against the real API.
- Group plans are not seeded. `functions/scripts/seed-group-demo.cjs` seeds Alice and Bob in a group, but it relies on the `seedNewUser` trigger timing, so it is not wired in here.
