// The Antigravity token reading tells "nothing ran today" (the ledger was read
// and holds no run) apart from a missing signal (the ledger cannot be read),
// and each says why and what comes next. power-station shows antigravityDetail
// as its tooltip; the allowance tracker builds its note from antigravityTokenGap.
import test from "node:test";
import assert from "node:assert/strict";

import { antigravityDetail, antigravityTokenGap, type AntigravityTokens } from "../token-usage";

const missing: AntigravityTokens = {
  today: null,
  estimated: false,
  signalMissing: {
    reason: "no Praxis token ledger at /Users/example/.praxis-mind/cost_ledger.sqlite",
    nextStep: "Praxis creates it with the first model call it records; if Praxis keeps its ledger elsewhere, start the dashboard with PRAXIS_LLM_CALLS_DB set to that file",
  },
};

test("nothing run today and a missing signal are different states, each with why and what comes next", () => {
  assert.deepEqual(antigravityTokenGap(null), {
    kind: "idle",
    reason: "no Antigravity run is recorded in Praxis's token ledger today",
    nextStep: "the next run is counted when Praxis records it",
  });
  assert.equal(
    antigravityDetail(null),
    "No Antigravity run is recorded in Praxis's token ledger today. The next run is counted when Praxis records it.",
  );

  assert.deepEqual(antigravityTokenGap(missing), { kind: "missing", ...(missing as { signalMissing: object }).signalMissing });
  assert.equal(
    antigravityDetail(missing),
    "Antigravity tokens not read: no Praxis token ledger at /Users/example/.praxis-mind/cost_ledger.sqlite. "
      + "Praxis creates it with the first model call it records; if Praxis keeps its ledger elsewhere, start the dashboard with PRAXIS_LLM_CALLS_DB set to that file.",
  );
});

test("a measured or estimated count has no gap, and usage that has not loaded claims nothing about today", () => {
  const measured: AntigravityTokens = { today: 28_242, estimated: false, measuredTurns: 2, missingTurns: 1 };
  assert.equal(antigravityTokenGap(measured), null);
  assert.equal(antigravityDetail(measured), "2 Antigravity usage records measured. 1 without a token reading");
  assert.equal(antigravityTokenGap({ today: 333, estimated: true }), null);
  assert.equal(antigravityDetail({ today: 333, estimated: true }), "Estimated from dispatch text volume. Excluded from daily totals.");
  assert.equal(antigravityTokenGap(undefined), null);
  assert.equal(antigravityDetail(undefined), "Antigravity token count not loaded");
});
