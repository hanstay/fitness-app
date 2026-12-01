const fs = require("fs");
const net = require("net");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const SKILL = path.resolve(__dirname, "..");
const REPO = path.resolve(SKILL, "../../..");
const VERIFY = path.join(REPO, ".verify");
const RUN = path.join(VERIFY, "run");
const EVIDENCE = path.join(VERIFY, "evidence");
const STATE = path.join(RUN, "state.json");
const LOG = path.join(RUN, "emulators.log");

const HOST = "127.0.0.1";
const PORTS = { hub: 4400, logging: 4500, hosting: 5000, functions: 5001, firestore: 8080, firestoreWs: 9150, auth: 9099, storage: 9199, eventarc: 9299, tasks: 9499 };
const APP_URL = `http://${HOST}:${PORTS.hosting}`;
const FIREBASE_TOOLS = "firebase-tools@15.37.0";

const USER = { uid: "verify-user-1", email: "verify@example.com", password: "verify-pass-123", displayName: "Vera Verify" };
const PROGRAM_ID = "verifyProgram1";

function projectId() {
  const src = fs.readFileSync(path.join(REPO, "public/js/firebase-init.js"), "utf8");
  const m = src.match(/projectId:\s*"([^"]+)"/);
  if (!m) throw new Error("projectId not found in public/js/firebase-init.js");
  return m[1];
}

const CREDENTIAL_VARS = [
  "GOOGLE_APPLICATION_CREDENTIALS", "FIREBASE_TOKEN", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT",
  "FIREBASE_CONFIG", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
];
const SECRET_PLACEHOLDER = "verify-skill-no-key";

function scrubCredentials(env) {
  for (const k of Object.keys(env)) {
    const key = process.platform === "win32" ? k.toUpperCase() : k;
    if (CREDENTIAL_VARS.includes(key) || key.startsWith("CLOUDSDK_")) delete env[k];
  }
  return env;
}

function emulatorEnv() {
  const env = scrubCredentials({ ...process.env });
  Object.assign(env, {
    XDG_CONFIG_HOME: path.join(RUN, "home-config"),
    CLOUDSDK_CONFIG: path.join(RUN, "gcloud-config"),
    GOOGLE_APPLICATION_CREDENTIALS: path.join(RUN, "no-credentials-on-purpose.json"),
    METADATA_SERVER_DETECTION: "none",
    FIRESTORE_EMULATOR_HOST: `${HOST}:${PORTS.firestore}`,
    FIREBASE_AUTH_EMULATOR_HOST: `${HOST}:${PORTS.auth}`,
    FIREBASE_STORAGE_EMULATOR_HOST: `${HOST}:${PORTS.storage}`,
  });
  return env;
}

const isLoopback = (hostPort) => /^(127\.0\.0\.1|localhost):\d+$/.test(hostPort || "");

function requireEmulatorHosts() {
  const bad = ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"].filter((k) => !isLoopback(process.env[k]));
  if (bad.length) {
    console.error(`Refusing to run: ${bad.join(", ")} must point at a loopback emulator (got ${bad.map((k) => process.env[k] || "unset").join(", ")}).`);
    process.exit(2);
  }
  scrubCredentials(process.env);
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return null; }
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function procInfo(pid) {
  if (!pidAlive(pid)) return null;
  try {
    if (process.platform === "linux") {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (fields[0] === "Z") return null;
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ");
      return { start: fields[19], ppid: Number(fields[1]), cmd };
    }
    if (process.platform === "win32") {
      const ps = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { $p.CreationDate.ToUniversalTime().ToString('o') + '|' + $p.CommandLine }`;
      const out = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" }).stdout.trim();
      if (!out) return null;
      const i = out.indexOf("|");
      return { start: out.slice(0, i), cmd: out.slice(i + 1) };
    }
    const ps = (field) => spawnSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    const start = ps("lstart");
    return start ? { start, cmd: ps("command") } : null;
  } catch {
    return null;
  }
}

const sameProcess = (entry) => !!entry && procInfo(entry.pid)?.start === entry.start;

function ownsRoot(state) {
  const info = state?.root && procInfo(state.root.pid);
  return !!info && info.start === state.root.start && info.cmd.includes("emulators:start");
}

function childPids() {
  const children = new Map();
  const add = (pid, ppid) => children.set(ppid, [...(children.get(ppid) || []), pid]);
  if (process.platform === "linux") {
    for (const d of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${d}/stat`, "utf8");
        add(Number(d), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
      } catch {}
    }
  } else {
    const out = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout;
    for (const line of out.trim().split("\n")) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      add(pid, ppid);
    }
  }
  return children;
}

function processTree(rootPid) {
  if (process.platform === "win32") {
    const info = procInfo(rootPid);
    return info ? [{ pid: rootPid, start: info.start }] : [];
  }
  const children = childPids();
  const tree = [];
  const queue = [rootPid];
  while (queue.length) {
    const pid = queue.shift();
    const info = procInfo(pid);
    if (!info) continue;
    tree.push({ pid, start: info.start });
    queue.push(...(children.get(pid) || []));
  }
  return tree;
}

function portInUse(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: HOST, port });
    sock.setTimeout(1000);
    sock.once("connect", () => { sock.destroy(); resolve(true); });
    sock.once("timeout", () => { sock.destroy(); resolve(false); });
    sock.once("error", () => resolve(false));
  });
}

async function getJson(url, init) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000), ...init });
  const text = await res.text();
  let body = text;
  try { body = JSON.parse(text); } catch {}
  return { status: res.status, body };
}

const fatal = (msg) => Object.assign(new Error(msg), { fatal: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, fn, timeoutMs, everyMs = 1000) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { if (e.fatal) throw e; last = e; }
    await sleep(everyMs);
  }
  throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for ${label}${last ? `: ${last.message}` : ""}`);
}

async function probeCallable(name, data = {}) {
  const { body } = await getJson(`http://${HOST}:${PORTS.functions}/${projectId()}/us-central1/${name}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }),
  });
  return body;
}

const secretManagerAttempts = () => {
  try { return fs.readFileSync(LOG, "utf8").split("\n").filter((l) => l.includes("Trying to access secret")); } catch { return []; }
};

async function runMarker() {
  const { status, body } = await getJson(`http://${HOST}:${PORTS.functions}/${projectId()}/us-central1/verifyRunMarker`);
  return status === 200 && typeof body === "object" ? body : null;
}

async function assertOurInstance() {
  const state = readState();
  const marker = await runMarker().catch(() => null);
  if (!state || !marker || marker.runId !== state.runId) {
    console.error("Refusing to run: no emulator suite started by this skill is answering (run launch.cjs first, or doctor.cjs to see why).");
    process.exit(2);
  }
  return state;
}

function decode(v) {
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return { __timestamp: v.timestampValue };
  if ("referenceValue" in v) return { __ref: v.referenceValue };
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decode);
  if ("mapValue" in v) return decodeFields(v.mapValue.fields || {});
  return v;
}
const decodeFields = (fields) => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decode(v)]));

async function readDoc(docPath) {
  const url = `http://${HOST}:${PORTS.firestore}/v1/projects/${projectId()}/databases/(default)/documents/${docPath}`;
  const { status, body } = await getJson(url, { headers: { Authorization: "Bearer owner" } });
  if (status === 404) return null;
  if (status !== 200) throw new Error(`Firestore emulator read ${docPath}: HTTP ${status}`);
  return decodeFields(body.fields || {});
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function evidenceDir(name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const base = path.join(EVIDENCE, `${stamp()}-${name}`);
  for (let n = 1; ; n++) {
    const dir = n === 1 ? base : `${base}-${n}`;
    try { fs.mkdirSync(dir); return dir; } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
}

function removeRun() {
  for (const link of [["functions", "node_modules"], ["public"]]) {
    try { fs.unlinkSync(path.join(RUN, ...link)); } catch {}
  }
  fs.rmSync(RUN, { recursive: true, force: true });
}

async function busyPorts() {
  const busy = [];
  for (const [name, port] of Object.entries(PORTS)) if (await portInUse(port)) busy.push(`${name}:${port}`);
  return busy;
}

const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");

function runNode(script, args = [], env = process.env) {
  const r = spawnSync(process.execPath, [path.join(__dirname, script), ...args], { stdio: "inherit", env });
  return r.status;
}

module.exports = {
  SKILL, REPO, VERIFY, RUN, EVIDENCE, STATE, LOG, HOST, PORTS, APP_URL, FIREBASE_TOOLS, USER, PROGRAM_ID, SECRET_PLACEHOLDER,
  projectId, emulatorEnv, requireEmulatorHosts, readState, pidAlive, procInfo, sameProcess, ownsRoot, processTree,
  portInUse, busyPorts, getJson, sleep, waitFor, fatal, probeCallable, secretManagerAttempts, runMarker, assertOurInstance,
  readDoc, evidenceDir, removeRun, writeJson, runNode,
};
