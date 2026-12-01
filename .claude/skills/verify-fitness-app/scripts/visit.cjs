const path = require("path");
const lib = require("./lib.cjs");
const { openApp, login, swState, recorder } = require("./browser.cjs");

const args = process.argv.slice(2);
const opt = (flag, dflt) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : dflt);
const VALUE_FLAGS = ["--wait", "--name"];
const target = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(args[i - 1]));

if (!target) {
  console.error("Usage: node visit.cjs <page.html[#hash]> [--wait <css selector>] [--name <evidence name>] [--anon] [--headed]");
  process.exit(2);
}

async function main() {
  await lib.assertOurInstance();
  const dir = lib.evidenceDir(opt("--name", `visit-${target.replace(/[^a-z0-9]+/gi, "-")}`));
  const { browser, page, net } = await openApp({ headless: !args.includes("--headed") });
  let pass = false;
  try {
    if (!args.includes("--anon")) await login(page);
    await page.goto(`${lib.APP_URL}/${target}`);
    await page.waitForSelector(opt("--wait", "body[data-auth=ready]"), { timeout: 30000 });
    await page.waitForLoadState("networkidle").catch(() => {});
    await recorder(dir)(page, "page");
    pass = !net.pageErrors.length;
    lib.writeJson(path.join(dir, "result.json"), {
      page: target, finalUrl: page.url(), title: await page.title(),
      h1: await page.locator("h1").first().textContent().catch(() => null),
      serviceWorker: await swState(page), pass, net,
    });
  } catch (err) {
    await recorder(dir)(page, "error").catch(() => {});
    lib.writeJson(path.join(dir, "result.json"), { page: target, finalUrl: page.url(), pass: false, error: err.message, net });
    console.error(`VISIT ERROR: ${err.message}`);
  } finally {
    await browser.close();
  }
  console.log(`${pass ? "VISIT OK" : "VISIT FAILED"} ${target}. Evidence: ${dir}`);
  process.exitCode = pass ? 0 : 1;
}

main();
