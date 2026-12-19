import { createVerificationDirectory } from "./verification-output.mjs";

// Pin os.tmpdir(), subprocesses and explicit fixtures to the same test run.
const directory = createVerificationDirectory("node-tests");
for (const key of ["PROJECT_TEST_TEMP", "TEMP", "TMP", "TMPDIR"]) process.env[key] = directory;
process.env.PYTHONDONTWRITEBYTECODE = "1";
