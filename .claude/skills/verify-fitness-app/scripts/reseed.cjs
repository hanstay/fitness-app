const lib = require("./lib.cjs");

process.exit(lib.runNode("seed.cjs", [], lib.emulatorEnv()));
