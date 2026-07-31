import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const leaderPidPath = process.env.STATIC_COMIC_TEST_LEADER_PID_PATH;
const descendantPidPath = process.env.STATIC_COMIC_TEST_DESCENDANT_PID_PATH;

if (leaderPidPath === undefined || descendantPidPath === undefined) {
  process.exit(2);
}

writeFileSync(leaderPidPath, String(process.pid), "utf8");
const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
  stdio: "ignore",
});
if (descendant.pid === undefined) {
  process.exit(3);
}
writeFileSync(descendantPidPath, String(descendant.pid), "utf8");
setInterval(() => {}, 1_000);
