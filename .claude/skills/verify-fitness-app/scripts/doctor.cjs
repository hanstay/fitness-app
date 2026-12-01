const lib = require("./lib.cjs");

const { HOST, PORTS, USER, PROGRAM_ID } = lib;
const EXPECTED = ["auth", "firestore", "functions", "hosting", "storage"];
const results = [];
const check = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
  } catch (e) {
    results.push({ name, ok: false, detail: e.message });
  }
};
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

async function main() {
  const state = lib.readState();
  const project = lib.projectId();

  await check("run state", async () => {
    must(state, `no ${lib.STATE}; nothing was launched by this skill`);
    must(lib.ownsRoot(state), `recorded pid ${state.root?.pid} is gone or now belongs to another process (stale state)`);
    return `pid ${state.root.pid}, started ${state.startedAt}`;
  });

  await check("hub lists our emulators", async () => {
    const { body } = await lib.getJson(`http://${HOST}:${PORTS.hub}/emulators`);
    must(typeof body === "object", "emulator hub on 4400 not answering");
    const wrong = EXPECTED.filter((e) => body[e]?.port !== PORTS[e] || body[e]?.host !== HOST);
    must(!wrong.length, `missing or on unexpected host/port: ${wrong.join(", ")}`);
    must(!body.ui, "Emulator UI is running: this is not a suite started by this skill (it disables the UI)");
    return EXPECTED.map((e) => `${e}:${body[e].port}`).join(" ");
  });

  await check("ownership marker + project id", async () => {
    const marker = await lib.runMarker();
    must(marker, "verifyRunMarker function not answering: functions emulator down or not ours");
    must(state && marker.runId === state.runId, `runId ${marker.runId} does not match state ${state?.runId}: not our instance`);
    must(marker.project === project, `functions run as ${marker.project}, web app expects ${project}`);
    must(marker.placeholderSecret === true, "the secret-declaring marker did not receive the .secret.local placeholder");
    must(marker.anthropicKey === false, "ANTHROPIC_API_KEY is visible to the functions runtime");
    return `runId ${marker.runId}, project ${marker.project}, placeholder secret stripped, no Anthropic key`;
  });

  await check("no production Secret Manager access", async () => {
    const attempts = lib.secretManagerAttempts();
    must(!attempts.length, `emulators.log: ${attempts[0]}`);
    return "emulators.log has no \"Trying to access secret\"";
  });

  await check("seeded auth user", async () => {
    const { body } = await lib.getJson(`http://${HOST}:${PORTS.auth}/identitytoolkit.googleapis.com/v1/projects/${project}/accounts:lookup`, {
      method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
      body: JSON.stringify({ localId: [USER.uid] }),
    });
    must(body?.users?.[0]?.email === USER.email, `${USER.email} not in the auth emulator (re-run seed: see SKILL.md)`);
    return USER.email;
  });

  await check("seeded program", async () => {
    const summary = await lib.readDoc(`users/${USER.uid}/state/summary`);
    must(summary?.currentProgramId === PROGRAM_ID, `users/${USER.uid}/state/summary.currentProgramId is ${summary?.currentProgramId}`);
    const program = await lib.readDoc(`users/${USER.uid}/programs/${PROGRAM_ID}`);
    must(program?.status === "active", "program doc missing or not active");
    return program.weeklyStructure.map((d) => `${d.day.slice(0, 3)}=${d.focus}`).join(" ");
  });

  await check("hosting serves the app", async () => {
    const res = await fetch(`${lib.APP_URL}/program.html`, { signal: AbortSignal.timeout(5000) });
    const html = await res.text();
    must(res.status === 200 && html.includes('id="pageTitle"'), `GET /program.html -> ${res.status}`);
    return `${lib.APP_URL}/program.html 200`;
  });

  await check("moveProgramDay callable", async () => {
    const body = await lib.probeCallable("moveProgramDay");
    must(body?.error?.status === "UNAUTHENTICATED", `unexpected answer ${JSON.stringify(body).slice(0, 120)}`);
    return "answers UNAUTHENTICATED without a token (registered, not mutated)";
  });

  for (const r of results) console.log(`${r.ok ? "OK  " : "FAIL"} ${r.name}: ${r.detail}`);
  const ok = results.every((r) => r.ok);
  console.log(ok ? "\nDOCTOR: healthy, ours, seeded. Safe to drive." : "\nDOCTOR: not usable. Fix the FAIL lines (or cleanup.cjs + launch.cjs).");
  process.exit(ok ? 0 : 1);
}

main();
