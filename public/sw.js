// Offline cache for the training plan PWA.
// Bump CACHE when you republish updated pages so phones fetch the new version.
const CACHE = 'trainer-2026-12-03-checkin-offline-1';
const ASSETS = [
  './', 'login.html', 'onboarding.html', 'dashboard.html', 'program.html', 'meals.html', 'profile.html', 'checkin.html',
  'styles/theme.css',
  'js/firebase-init.js', 'js/auth-guard.js', 'js/onboarding-wizard.js',
  'js/tab-bar.js', 'js/current-program.js', 'js/days.js', 'js/plan-updates.js',
  'js/plan-feedback.js', 'js/plan-history.js', 'js/exercise-swap.js', 'js/move-day.js', 'js/week-order.js', 'js/ui-messages.js',
  'js/events-editor.js', 'js/event-ids.js', 'js/after-race.js', 'js/after-race-view.js', 'debrief.html', 'js/race-debrief.js',
  'js/checkin.js', 'js/checkin-notes.js', 'js/checkin-questions.js', 'js/plan-update-readiness.js', 'js/generated/hevy-checkin.js',
  'js/intervals-oauth.js', 'js/commitments-editor.js',
  'update.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-512.png', 'icon-meals-180.png', 'icon-meals-512.png'
];

self.addEventListener('install', e => {
  // Cache the new assets but do NOT auto-activate — wait so update.js can show the
  // "Update available — Refresh" banner. The page messages 'skipWaiting' on tap.
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
});

self.addEventListener('message', e => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network-first for pages (so updates show when online), cache fallback when offline.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(resp => {
        const copy = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
        return resp;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('login.html')))
  );
});
