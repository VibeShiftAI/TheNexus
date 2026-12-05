// predev/prebuild must continue even if the worker fails or is interrupted.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const installed = fileURLToPath(new URL("../node_modules/@praxis/contract", import.meta.url));
const worker = fileURLToPath(new URL("./refresh-contract.py", import.meta.url));
// Cap this best-effort preflight at 15 seconds of the supervised startup.
const child = spawnSync("python3", [worker, process.execPath, ...process.argv.slice(2)], {
  timeout: 15_000, killSignal: "SIGKILL", stdio: "inherit",
});
if (child.status !== 0) {
  const reason = child.error?.message || child.signal || `worker exited ${child.status}`;
  console.warn(`[contract-freshness] Refresh failed (${reason}). Continuing with the installed copy at ${installed}.`);
}
