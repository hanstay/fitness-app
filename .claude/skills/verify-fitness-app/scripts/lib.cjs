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

function emulatorEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (CREDENTIAL_VARS.includes(k) || k.startsWith("CLOUDSDK_")) delete env[k];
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
  for (const k of CREDENTIAL_VARS) delete process.env[k];
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return null; }
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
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
  const dir = path.join(EVIDENCE, `${stamp()}-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");

function runNode(script, args = [], env = process.env) {
  const r = spawnSync(process.execPath, [path.join(__dirname, script), ...args], { stdio: "inherit", env });
  return r.status;
}

function killTree(pid) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try { process.kill(-pid, "SIGINT"); } catch {}
}

function forceKillTree(pid) {
  if (process.platform === "win32") return killTree(pid);
  try { process.kill(-pid, "SIGKILL"); } catch {}
}

module.exports = {
  fs, path, spawn, spawnSync,
  SKILL, REPO, VERIFY, RUN, EVIDENCE, STATE, LOG, HOST, PORTS, APP_URL, FIREBASE_TOOLS, USER, PROGRAM_ID,
  projectId, emulatorEnv, requireEmulatorHosts, readState, pidAlive, portInUse, getJson, sleep, waitFor,
  runMarker, assertOurInstance, fatal, readDoc, evidenceDir, writeJson, runNode, killTree, forceKillTree,
};
