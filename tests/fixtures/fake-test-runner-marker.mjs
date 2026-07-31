import { writeFileSync } from "node:fs";

const runnerStartedPath = process.env.STATIC_COMIC_TEST_RUNNER_STARTED_PATH;
if (runnerStartedPath === undefined) {
  process.exit(2);
}

writeFileSync(runnerStartedPath, String(process.pid), "utf8");
