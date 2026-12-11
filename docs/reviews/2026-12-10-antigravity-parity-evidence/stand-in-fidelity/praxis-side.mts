/**
 * The Praxis side of compare.mjs (task f7c2a738, 2026-12-10): prints, as one JSON line, what Praxis's own code
 * serves, from PRAXIS_DATA_DIR, which holds the case's model-registry.json:
 *   - the Model Control ladder (assembled from the functions src/routes/ops.ts ladderView calls), after
 *     saveLadderSettings takes PRAXIS_LADDER_SAVE when it is set (the body the dashboard sends), or the error
 *     Praxis answers 400 with when it refuses that body;
 *   - the Model Status board (src/usage/model-status.ts buildModelStatusBoard, Antigravity quota read by Praxis's
 *     own evaluateAntigravityQuota);
 *   - the Antigravity family of the usage reply (src/usage/usage-monitor.ts getUsageReport);
 *   - the council seat catalog (src/council/bench-config.ts readBenches).
 * The agy quota state is the stand-in's: the last `agy usage --json` read failed a minute ago and no reading is
 * current (recordAntigravityProbeFailure). PRAXIS_ROOT names the Praxis checkout. Run with Praxis's tsx.
 */
const root = process.env.PRAXIS_ROOT;
if (!root || !process.env.PRAXIS_DATA_DIR) throw new Error("PRAXIS_ROOT and PRAXIS_DATA_DIR are required");
const ladder = await import(`${root}/src/routing/ladder-settings.ts`);
const router = await import(`${root}/src/routing/model-router.ts`);
const board = await import(`${root}/src/usage/model-status.ts`);
const meters = await import(`${root}/src/usage/provider-meters.ts`);
const usage = await import(`${root}/src/usage/usage-monitor.ts`);
const benches = await import(`${root}/src/council/bench-config.ts`);

// src/routes/ops.ts PUT /api/models/ladder-settings: a body saveLadderSettings refuses is answered 400 with its message.
let saveError: string | null = null;
if (process.env.PRAXIS_LADDER_SAVE) {
  try { ladder.saveLadderSettings(JSON.parse(process.env.PRAXIS_LADDER_SAVE)); }
  catch (error) { saveError = error instanceof Error ? error.message : String(error); }
}

meters.recordAntigravityProbeFailure(Date.now() - 60_000);

// src/routes/ops.ts ladderView, step for step.
const state = ladder.getLadderState();
const modelsByPosition: Record<string, string[]> = ladder.ladderModelsByPosition(state.settings, state.fallbacks);
const named = (models: Iterable<string | null>): string[] => [...models].filter((m): m is string => m !== null);
const offered = [...new Set([...Object.values(modelsByPosition).flat(), ...named(Object.values(state.resolvedFallbacks))])];
const automaticFallbacks: Record<string, string | null> = ladder.ladderAutomaticFallbacks(offered);
const automaticFallbackGaps = Object.fromEntries(offered.flatMap((m) => {
  const gap = automaticFallbacks[m] === null ? ladder.automaticFallbackGap(m) : undefined;
  return gap ? [[m, gap]] : [];
}));
const behindAntigravity: Record<string, string> = ladder.antigravityAutomaticFallbacks();
const models = [...new Set([...offered, ...named(Object.values(automaticFallbacks)), ...Object.values(behindAntigravity)])];
const positions = ([1, 2, 3, 4, 5] as const).map((position) => ({
  position,
  model: state.settings[position],
  fallback: state.fallbacks[position],
  resolvedFallback: state.resolvedFallbacks[position],
  ...(state.fallbackGaps[position] ? { fallbackGap: state.fallbackGaps[position] } : {}),
  thinkingLevel: router.positionThinkingLevel(position, state.settings[position]),
  starting: state.starting.includes(position),
}));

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
  ladder: {
    positions,
    models,
    modelsByPosition,
    labels: ladder.ladderModelLabels(models),
    providers: ladder.ladderModelProviders(models),
    classes: ladder.ladderModelClasses(models),
    automaticFallbacks,
    automaticFallbackGaps,
    antigravityAutomaticFallbacks: behindAntigravity,
    notices: state.notices,
  },
  status,
  usage: { families: { antigravity: usage.getUsageReport().families.antigravity } },
  benches: { catalog: benches.readBenches().catalog },
});
// Praxis modules can leave timers running, so exit once the line is written. A pipe on macOS takes a write
// asynchronously, and exiting straight after a line longer than the pipe's buffer cuts the line short.
process.stdout.write(`${result}\n`, () => process.exit(0));
