const path = require("path");
const lib = require("./lib.cjs");
const { openApp, login, openProgram, swState, recorder } = require("./browser.cjs");

const PROGRAM_DOC = `users/${lib.USER.uid}/programs/${lib.PROGRAM_ID}`;
const FROM = 0;
const TO = 2;

async function drag(page, fromSlot, toSlot) {
  const handle = page.locator(`#rearrangeList .rw-handle[data-slot="${fromSlot}"]`);
  const target = page.locator(`#rearrangeList .rw-row[data-slot="${toSlot}"]`);
  const a = await handle.boundingBox();
  const b = await target.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 30, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

async function main() {
  await lib.assertOurInstance();
  if (!process.argv.includes("--no-reseed") && lib.runNode("seed.cjs", [], lib.emulatorEnv()) !== 0) {
    console.error("JOURNEY FAILED: reseed failed");
    process.exit(1);
  }

  const dir = lib.evidenceDir("rearrange-week");
  const capture = recorder(dir);
  const checks = [];
  const expect = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });

  const before = await lib.readDoc(PROGRAM_DOC);
  lib.writeJson(path.join(dir, "firestore-before.json"), before);
  const focusBefore = before.weeklyStructure.map((d) => d.focus);
  const expected = focusBefore.slice();
  expected.splice(TO, 0, ...expected.splice(FROM, 1));

  const { browser, page, net } = await openApp({ headless: !process.argv.includes("--headed") });
  try {
    await login(page);
    const weekBefore = await openProgram(page);
    await capture(page, "program-before");

    await page.getByRole("button", { name: /Rearrange week/ }).click();
    const sheet = page.getByRole("dialog", { name: "Rearrange your week" });
    await sheet.waitFor();
    await capture(page, "sheet-open");

    await drag(page, FROM, TO);
    const sheetNames = await page.$$eval("#rearrangeList .rw-text b", (bs) => bs.map((b) => b.textContent));
    const summary = await page.textContent("#rearrangeSummary");
    await capture(page, "sheet-after-drag");
    expect("sheet shows the dragged order", JSON.stringify(sheetNames) === JSON.stringify(expected), sheetNames.join(" | "));
    expect("summary counts 3 changed days", /^3 days change/.test(summary), summary);

    await page.getByRole("button", { name: "Save new order" }).click();
    await sheet.waitFor({ state: "hidden", timeout: 30000 });
    const toast = await page.getByText("Saved your new week.").textContent({ timeout: 10000 }).catch(() => null);
    expect("toast confirms save", toast, toast);
    await capture(page, "program-after-save");

    const after = await lib.readDoc(PROGRAM_DOC);
    lib.writeJson(path.join(dir, "firestore-after.json"), after);
    const focusAfter = after.weeklyStructure.map((d) => d.focus);
    expect("Firestore weeklyStructure has the new order", JSON.stringify(focusAfter) === JSON.stringify(expected), focusAfter.join(" | "));
    const movedSession = after.sessions.find((s) => s.label === focusBefore[FROM]);
    expect(`Firestore session "${focusBefore[FROM]}" moved to ${after.weeklyStructure[TO].day}`, movedSession?.day === after.weeklyStructure[TO].day, movedSession?.day);
    expect("Firestore weekEditedAt set", after.weekEditedAt?.__timestamp, after.weekEditedAt?.__timestamp);

    await page.reload();
    const weekAfter = await openProgram(page);
    await capture(page, "program-after-reload");
    expect("reloaded page shows the new order", JSON.stringify(weekAfter.map((d) => d.focus)) === JSON.stringify(expected), weekAfter.map((d) => d.focus).join(" | "));

    const sw = await swState(page);
    expect("no service worker controls the page", !sw.controller && sw.registrations === 0, JSON.stringify(sw));
    expect("no page errors", !net.pageErrors.length, net.pageErrors.join("; "));

    const result = { journey: "rearrange-week", entry: "program.html > Rearrange week > drag handle > Save new order", pass: checks.every((c) => c.ok), checks, weekBefore, weekAfter, net };
    lib.writeJson(path.join(dir, "result.json"), result);
    for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
    console.log(`\n${result.pass ? "JOURNEY PASSED" : "JOURNEY FAILED"}. Evidence: ${dir}`);
    process.exitCode = result.pass ? 0 : 1;
  } catch (err) {
    await capture(page, "error").catch(() => {});
    lib.writeJson(path.join(dir, "result.json"), { journey: "rearrange-week", pass: false, error: err.message, checks, net });
    console.error(`JOURNEY ERROR: ${err.message}\nEvidence: ${dir}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
