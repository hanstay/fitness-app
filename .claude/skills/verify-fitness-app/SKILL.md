---
name: verify-fitness-app
description: Start the fitness app (Hybrid Training Plan web app in public/, backed by Firebase emulators and the functions/ callables) locally with a seeded user and program, drive it like a user in a headless browser with Playwright, and save screenshots plus Firestore state as evidence. Use whenever you change public/ pages or JS, a callable the UI uses, or Firestore rules, and need to prove the change works in the real app rather than only in unit tests.
---

# Verify the fitness app

The web app has no frontend tests. This skill is how you prove a UI change: launch the real app against local emulators, drive it in Chromium, and save before/after screenshots and the Firestore documents behind them.

All commands run from the repo root. They are plain Node scripts and work the same on Linux, macOS and Windows. Set `$S` to the scripts folder first:

```
S=.claude/skills/verify-fitness-app/scripts            # bash / zsh
$S=".claude/skills/verify-fitness-app/scripts"         # PowerShell
```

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
3. Starts `npx firebase-tools@15.37.0 emulators:start` detached and logs to `.verify/run/emulators.log`. It records the root pid with its OS start time in `.verify/run/state.json`, and once the suite is up it also records the whole process tree (pid + start time each). The Firestore Java emulator runs in a process group of its own, so only a tree walk finds it.
4. Waits for "All emulators ready", then for the marker. Checks that the marker received only the placeholder secret, that `moveProgramDay` answers `UNAUTHENTICATED` to an anonymous call, and that `emulators.log` has no "Trying to access secret" line.
5. Seeds (see below), then logs in as the seeded user in Chromium, opens `program.html` and requires 7 days in the week strip and a Rearrange week button.

Ready is the line `READY http://127.0.0.1:5000  user verify@example.com / verify-pass-123  evidence <dir>`. Any failure prints the emulator log tail and cleans up after itself. Firestore runs in memory, so every launch starts from an empty data dir.

Seed (`scripts/seed.cjs`, run by launch and by the journey): auth user `verify@example.com` / `verify-pass-123`, uid `verify-user-1`, onboarding complete; a personal program `users/verify-user-1/programs/verifyProgram1` with a 7-day week (Mon Upper A, Tue Lower A, Wed Rest, Thu Upper B, Fri Lower B, Sat Easy Run, Sun Rest); `state/summary.currentProgramId` pointing at it. No Claude call is needed for any page to render. Reset to it at any time with `node $S/reseed.cjs`.

### Why the project id is `fitness-app-47a06`, and why that is still safe

`public/js/firebase-init.js` hardcodes `projectId: "fitness-app-47a06"`, and the browser SDK builds callable URLs from it (`127.0.0.1:5001/fitness-app-47a06/...`). A `demo-*` emulator would 404 every callable. The skill reads the id from that file and uses it, and blocks production another way:

- The browser only reaches `127.0.0.1`/`localhost`, the Firebase SDK on www.gstatic.com and Google Fonts. Every other request (googleapis.com, cloudfunctions.net, anthropic.com, ...) is aborted and listed under `net.blocked` in the evidence. `firebase-init.js` connects to the emulators because the page is served from 127.0.0.1.
- The emulator process gets no credentials: `ANTHROPIC_API_KEY`, `FIREBASE_TOKEN`, `CLOUDSDK_*` and friends are removed, `GOOGLE_APPLICATION_CREDENTIALS` points at a file that does not exist (so no Application Default Credentials), and `XDG_CONFIG_HOME` points into `.verify/run`, so firebase-tools does not see your `firebase login`.
- The functions shim runs from `.verify/run/functions`, so `functions/.env` is never loaded.
- Secret Manager: callables that declare `secrets: ["ANTHROPIC_API_KEY"]` (generation, swap suggestions, body scan) make the functions emulator fetch the secret from production Secret Manager unless `.secret.local` supplies a non-empty value. An empty value counts as missing. Launch writes `.verify/run/functions/.secret.local` with `ANTHROPIC_API_KEY=verify-skill-no-key`, so the emulator never asks Secret Manager. The shim's first line deletes the key from the environment when it equals that placeholder, so `functions/src/lib/claude.ts` throws "ANTHROPIC_API_KEY is not configured" before any network call. `verifyRunMarker` declares the same secret, so doctor tests this exact path: the marker must report `placeholderSecret: true, anthropicKey: false`. Launch and doctor also fail if `emulators.log` contains "Trying to access secret".
- Every admin SDK service the functions use (auth, firestore, storage) is emulated. firebase-tools warns that database, pubsub, apphosting and dataconnect "will affect production"; the functions use none of them, and without credentials such a call could not authenticate anyway.
- firebase-tools still makes its own non-project requests, such as the CLI MOTD and remote config from firebase-public.firebaseio.com. They carry no project data, and in a sandbox that blocks them the log says "Unable to fetch the CLI MOTD".
- `seed.cjs` refuses unless `FIRESTORE_EMULATOR_HOST` and `FIREBASE_AUTH_EMULATOR_HOST` are set to loopback, and unless this skill's own run marker answers. Journeys and `visit.cjs` also refuse without the marker.

## Doctor

```
node $S/doctor.cjs
```

This is read-only. Run it first whenever something looks off. It checks that the recorded root pid is alive and still the same process (start time plus an `emulators:start` command line), that the hub (4400) lists our emulators on our ports with no Emulator UI (a hand-started `firebase emulators:start` has the UI, so that tells the two apart), and that `verifyRunMarker` returns this run's id, the expected project id, `placeholderSecret: true` and `anthropicKey: false`. It checks that the log shows no Secret Manager access. It also checks that the seeded auth user and active program exist, that hosting serves `program.html`, and that `moveProgramDay` is registered. Exit 0 with `DOCTOR: healthy, ours, seeded. Safe to drive.`, else exit 1 with the failing lines.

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

Cleanup only touches processes it can prove it started.

- **Ownership check.** The root pid counts as ours only if its OS start time matches the one in `state.json` and its command line contains `emulators:start`. Start time comes from `/proc/<pid>/stat` on Linux, `ps -o lstart=` on macOS and `Win32_Process.CreationDate` on Windows. If the pid now belongs to another process, cleanup says so, leaves it alone, and treats the state as stale. Launch discards stale state, unless a process from that run's recorded tree is still alive; then it stops and asks you to run cleanup.cjs first.
- **Linux and macOS.** Cleanup walks the live descendant tree of the owned root, plus any recorded tree entry whose start time still matches. That covers the Java emulator in its own process group, and orphans. It sends SIGINT to the root's group and to each of those pids. After 30s it sends SIGKILL to exactly the ones still alive.
- **Windows.** It runs `taskkill /PID <root> /T /F`, but only if the root is owned.
- It never kills by process name.
- It removes `.verify/run/` only once those processes are gone and the skill's ports are closed. Otherwise it keeps the folder, exits 1, and can be re-run.
- It reports any port that something else holds without touching it, and lists the evidence it kept.

Run it after every session, and after any failed launch that did not clean up after itself.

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
- Firestore-triggered and scheduled functions (`onProgramGenerationRequested`, `onMealPlanGenerationRequested`, `sweepStaleGenerations`) and the `functions-auth` codebase (`seedNewUser`) are not loaded. As a result, "Update my plan" and "Generate" queue a request that nothing processes, and accounts created through the sign-up form get no `users/{uid}` doc. Anything that needs Claude (program/meal generation, body-scan parsing, exercise-swap suggestions) fails with "ANTHROPIC_API_KEY is not configured" (inferred from `claude.ts`; `suggestExerciseSwaps` was probed only anonymously). That is by design: never verify those against the real API.
- Group plans are not seeded. `functions/scripts/seed-group-demo.cjs` seeds Alice and Bob in a group, but it relies on the `seedNewUser` trigger timing, so it is not wired in here.
