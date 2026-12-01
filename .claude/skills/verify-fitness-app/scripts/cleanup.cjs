const lib = require("./lib.cjs");

async function main() {
  const state = lib.readState();
  if (state?.pid && lib.pidAlive(state.pid)) {
    console.log(`Stopping emulator process tree started by this skill (pid ${state.pid})...`);
    lib.killTree(state.pid);
    try {
      await lib.waitFor("emulators to stop", () => !lib.pidAlive(state.pid), 30000, 500);
    } catch {
      console.log("Still running after 30s; force-killing the same process tree.");
      lib.forceKillTree(state.pid);
      await lib.sleep(2000);
    }
  } else {
    console.log(state ? `Recorded pid ${state.pid} is not running.` : "No run state found; nothing started by this skill is running.");
  }

  for (const link of [["functions", "node_modules"], ["public"]]) {
    try { lib.fs.unlinkSync(lib.path.join(lib.RUN, ...link)); } catch {}
  }
  lib.fs.rmSync(lib.RUN, { recursive: true, force: true });
  console.log(`Removed scratch dir ${lib.RUN}`);

  const busy = [];
  for (const [name, port] of Object.entries(lib.PORTS)) if (await lib.portInUse(port)) busy.push(`${name}:${port}`);
  if (busy.length) console.log(`Ports still answering (not touched, not ours or still closing): ${busy.join(", ")}`);

  const kept = lib.fs.existsSync(lib.EVIDENCE) ? lib.fs.readdirSync(lib.EVIDENCE) : [];
  console.log(`Evidence kept in ${lib.EVIDENCE} (${kept.length} run${kept.length === 1 ? "" : "s"}${kept.length ? `, latest ${kept.sort().at(-1)}` : ""})`);
}

main();
