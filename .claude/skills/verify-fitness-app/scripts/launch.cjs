const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const lib = require("./lib.cjs");
const { openApp, login, openProgram, recorder } = require("./browser.cjs");

const { RUN, REPO, PORTS } = lib;
const EMULATORS = ["auth", "firestore", "functions", "hosting", "storage"];

function fail(msg) {
  console.error(`LAUNCH FAILED: ${msg}`);
  process.exit(1);
}

async function preflight() {
  const state = lib.readState();
  if (state && lib.ownsRoot(state)) fail(`a run started by this skill is still up (pid ${state.root.pid}). Run doctor.cjs, or cleanup.cjs first.`);
  if (state && (state.tree || []).some(lib.sameProcess)) fail("a previous run left processes running. Run cleanup.cjs first.");
  if (state) {
    console.log("Found stale run state (its process is gone or the pid now belongs to something else); discarding it.");
    lib.removeRun();
  }
  const busy = await lib.busyPorts();
  if (busy.length) fail(`ports already in use, not started by this skill: ${busy.join(", ")}. Stop whatever owns them (e.g. your own \`firebase emulators:start\`); this skill never kills processes it did not start.`);
  if (spawnSync("java", ["-version"], { stdio: "ignore" }).status !== 0) fail("Java is not on PATH (the Firestore emulator needs Java 11+).");
  if (!fs.existsSync(path.join(REPO, "functions/node_modules/firebase-functions"))) {
    fail("functions dependencies are missing. Run: npm --prefix functions ci --legacy-peer-deps");
  }
}

function buildFunctions() {
  console.log("Building functions (npm --prefix functions run build)...");
  const r = spawnSync("npm", ["--prefix", "functions", "run", "build"], { cwd: REPO, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) fail("functions build failed.");
}

function writeScratch(runId) {
  lib.removeRun();
  const fnDir = path.join(RUN, "functions");
  fs.mkdirSync(fnDir, { recursive: true });
  const realPkg = JSON.parse(fs.readFileSync(path.join(REPO, "functions/package.json"), "utf8"));
  lib.writeJson(path.join(fnDir, "package.json"), {
    name: "verify-functions-shim", private: true, main: "index.js",
    engines: realPkg.engines, dependencies: realPkg.dependencies,
  });
  fs.writeFileSync(path.join(fnDir, ".secret.local"), `ANTHROPIC_API_KEY=${lib.SECRET_PLACEHOLDER}\n`);
  fs.writeFileSync(path.join(fnDir, "index.js"), [
    `const placeholderSecret = process.env.ANTHROPIC_API_KEY === ${JSON.stringify(lib.SECRET_PLACEHOLDER)};`,
    `if (placeholderSecret) delete process.env.ANTHROPIC_API_KEY;`,
    `const real = require(${JSON.stringify(path.join(REPO, "functions/lib/index.js"))});`,
    `const { onRequest } = require("firebase-functions/v2/https");`,
    `for (const [name, fn] of Object.entries(real)) {`,
    `  const ep = fn && fn.__endpoint;`,
    `  if (ep && (ep.callableTrigger || ep.httpsTrigger)) exports[name] = fn;`,
    `}`,
    `exports.verifyRunMarker = onRequest({ secrets: ["ANTHROPIC_API_KEY"] }, (req, res) => res.json({`,
    `  runId: ${JSON.stringify(runId)}, project: process.env.GCLOUD_PROJECT, anthropicKey: !!process.env.ANTHROPIC_API_KEY, placeholderSecret,`,
    `}));`,
    ``,
  ].join("\n"));
  fs.symlinkSync(path.join(REPO, "functions/node_modules"), path.join(fnDir, "node_modules"), "junction");
  fs.symlinkSync(path.join(REPO, "public"), path.join(RUN, "public"), "junction");
  for (const f of ["firestore.rules", "firestore.indexes.json", "storage.rules"]) fs.copyFileSync(path.join(REPO, f), path.join(RUN, f));
  lib.writeJson(path.join(RUN, "firebase.json"), {
    firestore: { rules: "firestore.rules", indexes: "firestore.indexes.json" },
    storage: { rules: "storage.rules" },
    functions: [{ source: "functions", codebase: "default" }],
    hosting: {
      public: "public",
      ignore: ["firebase.json", "**/.*", "**/node_modules/**"],
      cleanUrls: true,
      trailingSlash: false,
      headers: [{ source: "**", headers: [{ key: "Cache-Control", value: "no-cache" }] }],
    },
    emulators: {
      singleProjectMode: true,
      hub: { host: lib.HOST, port: PORTS.hub },
      logging: { host: lib.HOST, port: PORTS.logging },
      auth: { host: lib.HOST, port: PORTS.auth },
      functions: { host: lib.HOST, port: PORTS.functions },
      firestore: { host: lib.HOST, port: PORTS.firestore, websocketPort: PORTS.firestoreWs },
      hosting: { host: lib.HOST, port: PORTS.hosting },
      storage: { host: lib.HOST, port: PORTS.storage },
      ui: { enabled: false },
    },
  });
}

function startEmulators(runId) {
  const args = ["--yes", lib.FIREBASE_TOOLS, "emulators:start", "--only", EMULATORS.join(","), "--project", lib.projectId(), "--config", "firebase.json"];
  const log = fs.openSync(lib.LOG, "a");
  const child = spawn("npx", args, {
    cwd: RUN, env: lib.emulatorEnv(), stdio: ["ignore", log, log],
    detached: true, windowsHide: true, shell: process.platform === "win32",
  });
  child.unref();
  const root = { pid: child.pid, start: lib.procInfo(child.pid)?.start };
  lib.writeJson(lib.STATE, { runId, root, tree: [root], startedAt: new Date().toISOString(), projectId: lib.projectId(), ports: PORTS, appUrl: lib.APP_URL, log: lib.LOG });
  console.log(`Started emulators (pid ${child.pid}); log: ${lib.LOG}`);
  return child.pid;
}

const tail = () => fs.readFileSync(lib.LOG, "utf8").split("\n").slice(-25).join("\n");

async function main() {
  await preflight();
  if (!process.argv.includes("--no-build")) buildFunctions();
  const runId = crypto.randomUUID();
  writeScratch(runId);
  const pid = startEmulators(runId);

  try {
    await lib.waitFor("the emulator suite (\"All emulators ready\" in the log)", () => {
      if (!lib.pidAlive(pid)) throw lib.fatal("firebase-tools exited before the suite was ready");
      return /All emulators ready/.test(fs.readFileSync(lib.LOG, "utf8"));
    }, 240000);
    const state = lib.readState();
    lib.writeJson(lib.STATE, { ...state, tree: lib.processTree(pid) });
    const marker = await lib.waitFor("the run marker function", async () => {
      const m = await lib.runMarker();
      return m?.runId === runId && m;
    }, 60000);
    if (marker.anthropicKey || !marker.placeholderSecret) throw new Error(`secret guard not in effect: ${JSON.stringify(marker)}`);
    const callable = await lib.probeCallable("moveProgramDay");
    if (callable?.error?.status !== "UNAUTHENTICATED") throw new Error(`moveProgramDay callable not serving (got ${JSON.stringify(callable).slice(0, 200)})`);
    const attempts = lib.secretManagerAttempts();
    if (attempts.length) throw new Error(`firebase-tools tried production Secret Manager: ${attempts[0]}`);

    if (lib.runNode("seed.cjs", [], lib.emulatorEnv()) !== 0) throw new Error("seed failed");

    const dir = lib.evidenceDir("launch-ready");
    const { browser, page, net } = await openApp();
    try {
      await login(page);
      const week = await openProgram(page);
      await page.waitForSelector("#rearrangeWeek", { timeout: 15000 });
      await recorder(dir)(page, "program-ready");
      lib.writeJson(path.join(dir, "ready.json"), { runId, week, net });
      if (week.length !== 7) throw new Error(`program rendered ${week.length} days, expected 7`);
      console.log(`Smoke check: logged in as ${lib.USER.email}, program shows ${week.map((d) => `${d.day} ${d.focus}`).join(" | ")}`);
      console.log(`Firebase SDK served from: ${net.sdkSource}`);
    } finally {
      await browser.close();
    }
    lib.writeJson(lib.STATE, { ...lib.readState(), tree: lib.processTree(pid) });
    console.log(`\nREADY ${lib.APP_URL}  user ${lib.USER.email} / ${lib.USER.password}  evidence ${dir}`);
  } catch (err) {
    console.error(`\n--- emulator log tail ---\n${tail()}\n---`);
    console.error(`LAUNCH FAILED: ${err.message}\nCleaning up what this launch started...`);
    lib.runNode("cleanup.cjs");
    process.exit(1);
  }
}

main();
