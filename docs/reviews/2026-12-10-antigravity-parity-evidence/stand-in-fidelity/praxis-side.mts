/**
 * The Praxis side of compare.mjs (task f7c2a738, 2026-12-10): prints, as one JSON line, what Praxis's own code
 * serves, from PRAXIS_DATA_DIR, which holds the case's model-registry.json:
 *   - the Model Control ladder, as Praxis's own route answers GET /api/models/ladder-settings (src/routes/ops.ts
 *     createOpsRouter, mounted on a loopback port as tests/ladder_positions.test.ts mounts it), after its PUT takes
 *     PRAXIS_LADDER_SAVE when it is set (the body the dashboard sends), or the error that PUT answers 400 with when
 *     Praxis refuses the body;
 *   - the Model Status board (src/usage/model-status.ts buildModelStatusBoard, Antigravity quota read by Praxis's
 *     own evaluateAntigravityQuota);
 *   - the Antigravity family of the usage reply (src/usage/usage-monitor.ts getUsageReport);
 *   - the council seat catalog (src/council/bench-config.ts readBenches).
 * The agy quota state is the stand-in's: the last `agy usage --json` read failed a minute ago and no reading is
 * current (recordAntigravityProbeFailure). PRAXIS_ROOT names the Praxis checkout. Run with Praxis's tsx.
 */
const root = process.env.PRAXIS_ROOT;
if (!root || !process.env.PRAXIS_DATA_DIR) throw new Error("PRAXIS_ROOT and PRAXIS_DATA_DIR are required");
const router = await import(`${root}/src/routing/model-router.ts`);
const board = await import(`${root}/src/usage/model-status.ts`);
const meters = await import(`${root}/src/usage/provider-meters.ts`);
const usage = await import(`${root}/src/usage/usage-monitor.ts`);
const benches = await import(`${root}/src/council/bench-config.ts`);
const express = (await import(`${root}/node_modules/express/index.js`)).default;
const { createOpsRouter } = await import(`${root}/src/routes/ops.ts`);

// Praxis's own ladder route: its PUT answers a body saveLadderSettings refuses with 400 and that message, and its
// GET is the ladder the card reads. Mounted as tests/ladder_positions.test.ts mounts it.
const app = express();
app.use(express.json());
app.use(createOpsRouter());
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/models/ladder-settings`;
let saveError: string | null = null;
if (process.env.PRAXIS_LADDER_SAVE) {
  const saved = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: process.env.PRAXIS_LADDER_SAVE });
  // The body is read as text first: Express answers an error the route does not handle with an HTML page, and that
  // page, with its status, is the error to report, not a JSON parse failure.
  const body = await saved.text();
  const reply = (() => { try { return JSON.parse(body) as { error?: unknown }; } catch { return null; } })();
  if (saved.status === 400 && typeof reply?.error === "string") saveError = reply.error;
  else if (!saved.ok) throw new Error(`Praxis's ladder save answered ${saved.status}: ${body}`);
}

meters.recordAntigravityProbeFailure(Date.now() - 60_000);

const read = await fetch(url);
if (!read.ok) throw new Error(`Praxis's ladder read answered ${read.status}: ${await read.text()}`);
const ladderReply = await read.json();
await new Promise<void>((resolve) => server.close(() => resolve()));

// The board with every CLI available, no usage recorded today and Fable credits in, as the stand-in's usage reads
// (dashboard/scripts/antigravity-parity-check-api.cjs usageState); the Antigravity quota is read from the meters above.
const status = board.buildModelStatusBoard({
  usage: { families: {} },
  executorAvailability: () => ({ available: true }),
  fable: { out: false },
  scorer: { model: router.scorerModel({}), mode: "cli" },
  pressure: { claudeCooling: false, claudeSuspended: false, codexCooling: false, codexSuspended: false, codexUsedPercent: null },
} as never);

const result = JSON.stringify({
  saveError,
  ladder: ladderReply,
  status,
  usage: { families: { antigravity: usage.getUsageReport().families.antigravity } },
  benches: { catalog: benches.readBenches().catalog },
});
// Praxis modules can leave timers running, so exit once the line is written. A pipe on macOS takes a write
// asynchronously, and exiting straight after a line longer than the pipe's buffer cuts the line short.
process.stdout.write(`${result}\n`, () => process.exit(0));
