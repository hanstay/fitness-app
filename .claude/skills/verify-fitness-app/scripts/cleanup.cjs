const fs = require("fs");
const { spawnSync } = require("child_process");
const lib = require("./lib.cjs");

function ourProcesses(state) {
  const owned = lib.ownsRoot(state);
  const byPid = new Map();
  if (owned) for (const p of lib.processTree(state.root.pid)) byPid.set(p.pid, p);
  for (const p of state.tree || []) if (!byPid.has(p.pid) && lib.sameProcess(p)) byPid.set(p.pid, p);
  return { owned, procs: [...byPid.values()] };
}

const stillAlive = (procs) => procs.filter(lib.sameProcess);

async function stop(state) {
  const { owned, procs } = ourProcesses(state);
  if (!owned && state.root) {
    const info = lib.procInfo(state.root.pid);
    console.log(info
      ? `Recorded pid ${state.root.pid} is now a different process (${info.cmd.slice(0, 80)}); not touching it. State is stale.`
      : `Recorded pid ${state.root.pid} is not running.`);
  }
  if (!procs.length) return true;

  console.log(`Stopping ${procs.length} process(es) started by this skill (root pid ${state.root.pid}): ${procs.map((p) => p.pid).join(", ")}`);
  if (process.platform === "win32") {
    if (owned) spawnSync("taskkill", ["/PID", String(state.root.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    if (owned) try { process.kill(-state.root.pid, "SIGINT"); } catch {}
    for (const p of procs) try { process.kill(p.pid, "SIGINT"); } catch {}
  }
  try {
    await lib.waitFor("emulators to stop", () => !stillAlive(procs).length, 30000, 500);
  } catch {
    const left = stillAlive(procs);
    console.log(`Still running after 30s: ${left.map((p) => p.pid).join(", ")}. Sending SIGKILL to exactly those pids.`);
    for (const p of left) try { process.kill(p.pid, "SIGKILL"); } catch {}
    await lib.waitFor("killed processes to exit", () => !stillAlive(procs).length, 10000, 250).catch(() => {});
  }
  const left = stillAlive(procs);
  if (left.length) console.log(`Could not stop: ${left.map((p) => p.pid).join(", ")}`);
  return !left.length;
}

async function main() {
  const state = lib.readState();
  if (!state) console.log("No run state found; nothing started by this skill is running.");
  const stopped = state ? await stop(state) : true;

  let busy = [];
  try {
    await lib.waitFor("ports to close", async () => !(busy = await lib.busyPorts()).length, state ? 15000 : 1, 500);
  } catch {}

  if (state && (!stopped || busy.length)) {
    console.log(`Keeping ${lib.RUN} so cleanup can be re-run.${busy.length ? ` Ports still answering: ${busy.join(", ")}.` : ""}`);
    process.exitCode = 1;
  } else {
    lib.removeRun();
    console.log(`Removed scratch dir ${lib.RUN}`);
    if (busy.length) console.log(`Ports answering that this skill did not start (not touched): ${busy.join(", ")}`);
  }

  const kept = fs.existsSync(lib.EVIDENCE) ? fs.readdirSync(lib.EVIDENCE).sort() : [];
  console.log(`Evidence kept in ${lib.EVIDENCE} (${kept.length} run${kept.length === 1 ? "" : "s"}${kept.length ? `, latest ${kept.at(-1)}` : ""})`);
}

main();
