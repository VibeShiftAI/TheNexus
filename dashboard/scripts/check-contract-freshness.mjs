// predev/prebuild must continue even if the worker fails or is interrupted.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const installed = fileURLToPath(new URL("../node_modules/@praxis/contract", import.meta.url));
const worker = fileURLToPath(new URL("./refresh-contract.py", import.meta.url));
// Ten stale refreshes of the real build with nested zod on macOS (2026-12-05)
// took at most 0.256s end to end. Allow ~60x that under load before continuing.
const ownProcessGroup = process.platform !== "win32";
const child = spawnSync("python3", [worker, process.execPath, ...process.argv.slice(2)], {
  timeout: 15_000, killSignal: "SIGKILL", detached: ownProcessGroup, stdio: "inherit",
});
if (child.status !== 0) {
  if (ownProcessGroup && child.signal) {
    // spawnSync kills the worker on timeout. Its import probe may still be running.
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") console.warn(`[contract-freshness] Probe cleanup failed: ${error.message}`);
    }
  }
  const reason = child.error?.message || child.signal || `worker exited ${child.status}`;
  let copy = installed;
  try {
    copy = realpathSync(installed);
  } catch {
    // A missing installation can still be identified by its expected path.
  }
  console.warn(`[contract-freshness] Refresh failed (${reason}). Continuing with the installed copy at ${copy}.`);
}
