const fs = require("fs");
const path = require("path");
const lib = require("./lib.cjs");

function loadPlaywright() {
  try {
    return require("playwright");
  } catch {
    console.error([
      "Playwright is not installed for this skill. From the repo root run:",
      "  npm --prefix .claude/skills/verify-fitness-app/scripts install",
      "  npx --prefix .claude/skills/verify-fitness-app/scripts playwright install chromium",
    ].join("\n"));
    process.exit(2);
  }
}

const LOCAL_HOSTS = new Set([lib.HOST, "localhost"]);
const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);
const SDK_DIR = path.join(lib.REPO, "functions/node_modules/firebase");

function localSdk(url) {
  const m = url.pathname.match(/^\/firebasejs\/([\d.]+)\/(firebase-[a-z-]+\.js)$/);
  if (!m) return null;
  const file = path.join(SDK_DIR, m[2]);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, "utf8").replace(/firebasejs\/\d+\.\d+\.\d+\//g, `firebasejs/${m[1]}/`);
}

async function openApp({ headless = true } = {}) {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ headless });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 430, height: 932 }, deviceScaleFactor: 1 });
  const net = { sdkSource: null, blocked: [], failedRequests: [], consoleErrors: [], pageErrors: [] };
  let cdnDown = false;

  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (LOCAL_HOSTS.has(url.hostname) || url.protocol === "data:") return route.continue();
    if (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) {
      if (!cdnDown) {
        try {
          const res = await route.fetch({ timeout: 8000 });
          if (res.ok()) { net.sdkSource ??= "cdn"; return route.fulfill({ response: res }); }
        } catch {}
        cdnDown = true;
      }
      const body = localSdk(url);
      if (!body) { net.blocked.push(url.href); return route.abort(); }
      net.sdkSource = "local-fallback";
      return route.fulfill({ status: 200, contentType: "application/javascript", body });
    }
    if (FONT_HOSTS.has(url.hostname) && !cdnDown) return route.continue();
    net.blocked.push(url.href);
    return route.abort();
  });

  const page = await context.newPage();
  watch(page, net);
  context.on("page", (p) => watch(p, net));
  return { browser, context, page, net };
}

function watch(page, net) {
  page.on("console", (m) => { if (m.type() === "error") net.consoleErrors.push(`${page.url()} ${m.text()}`); });
  page.on("pageerror", (e) => net.pageErrors.push(`${page.url()} ${e.message}`));
  page.on("requestfailed", (r) => net.failedRequests.push(`${r.url()} ${r.failure()?.errorText}`));
}

async function login(page, user = lib.USER) {
  await page.goto(`${lib.APP_URL}/login.html`);
  await page.waitForSelector("body[data-auth=ready] #authForm", { timeout: 30000 });
  await page.fill("#email", user.email);
  await page.fill("#password", user.password);
  await page.click("#submitBtn");
  await page.waitForURL(/\/dashboard(\.html)?$/, { timeout: 30000 });
  await page.waitForSelector("body[data-auth=ready]");
}

async function openProgram(page) {
  await page.goto(`${lib.APP_URL}/program.html`);
  await page.waitForSelector("#weekStrip .day-cell", { timeout: 30000 });
  return page.$$eval("#weekStrip .day-cell", (cells) => cells.map((c) => ({
    day: c.querySelector(".d").textContent.trim(),
    focus: c.querySelector(".f").textContent.trim(),
  })));
}

async function swState(page) {
  return page.evaluate(async () => ({
    controller: !!navigator.serviceWorker?.controller,
    registrations: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations()).length : 0,
    caches: typeof caches === "undefined" ? [] : await caches.keys(),
  }));
}

function recorder(dir) {
  let n = 0;
  return async function capture(page, label) {
    const base = path.join(dir, `${String(++n).padStart(2, "0")}-${label}`);
    await page.screenshot({ path: `${base}.png`, fullPage: true });
    fs.writeFileSync(`${base}.aria.yml`, await page.locator("body").ariaSnapshot());
    return base;
  };
}

module.exports = { openApp, login, openProgram, swState, recorder };
