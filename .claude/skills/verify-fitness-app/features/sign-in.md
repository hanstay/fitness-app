# Sign in

A user signs in with email and password on the login page and lands on the dashboard (or onboarding if their profile is not complete). An already signed-in user who opens the login page is sent straight on.

## Sub-features

- `signin-password` signs in with email and password.
- `signin-redirect` sends a signed-in user from `login.html` to `dashboard.html`.
- `signin-guard` sends a signed-out user on a protected page to `login.html`.
- `signin-google` signs in with Google (not drivable locally).

## How to get to it (user POV)

- Open the app root or `login.html`.
- Open any protected page (`program.html`, `dashboard.html`, ...) while signed out.

## Driving it with Playwright

Preconditions: baseline seed.

- **Sign in.** `login(page)` from `browser.cjs`: goto `/login.html`, wait for `body[data-auth=ready] #authForm`, fill `#email` and `#password`, click `#submitBtn` (label `Sign In`). Expect the URL to match `/\/dashboard(\.html)?$/` and `h1#greeting` to read `Hi Vera Verify`.
- **Guard.** In a fresh context, goto `/program.html`. Expect a redirect to `/login`.
- **Wrong password.** Fill a wrong password and submit. Expect `#errorBox` to become visible and the URL to stay on `/login`.

## Gotchas

- `#submitBtn` is disabled while a request is in flight, and its label turns into a spinner.
- Google sign-in (`#googleBtn`) opens a popup to accounts.google.com, which the browser allowlist blocks. Report it as skipped.
- Sign-up via "Create one" works against the auth emulator, but the `seedNewUser` auth trigger is not loaded, so the new user has no `users/{uid}` doc and the next page errors. Test sign-up only if you also check that error.
