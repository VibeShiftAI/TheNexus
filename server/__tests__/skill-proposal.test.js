const express = require("express");
const createRouter = require("../routes/skill-candidates");
const request = global.fetch;
const revision = "e".repeat(64);
let server, base, sign, authorize, upstream;
beforeEach(async () => {
  upstream = jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ ok: true }));
  authorize = jest.fn().mockResolvedValue({ ok: true, actor: { authority: "access_device" } });
  sign = jest.fn().mockReturnValue({ "X-Praxis-Operator-Provenance": "signed" });
  const app = express();
  app.use(express.json(), createRouter({ authorize, sign }));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = "http://127.0.0.1:" + server.address().port;
});
afterEach(async () => {
  upstream.mockRestore();
  await new Promise((resolve) => server.close(resolve));
});
const submit = (body, headers = {}) =>
  request(base + "/review-me/decide", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test.each(["implement", "revise", "reject-reviewed", "defer", "resume", "retry", "rollback"])(
  "binds %s to the operator and exact revision",
  async (decision) => {
    const feedback = decision === "revise" ? "Keep the first step." : "";
    const expected = { id: "review-me", revision, decision, feedback };
    const res = await submit({ decision, revision, feedback });
    expect(res.status).toBe(200);
    expect(authorize).toHaveBeenCalled();
    expect(sign).toHaveBeenCalledWith(JSON.stringify({ purpose: "skill-proposal", ...expected }), {
      surface: "nexus-skill-review",
    });
    const [, init] = upstream.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual(expected);
    expect(init.headers["X-Praxis-Operator-Provenance"]).toBe("signed");
  },
);

test("denies substituted identity, malformed requests, crossing origins, executor, missing key and unsigned callers", async () => {
  const body = { revision, decision: "implement" };
  for (const invalid of [
    { ...body, id: "mismatch" },
    { ...body, revision: "old" },
    { revision, decision: "revise", feedback: "   " },
    { ...body, decision: "nonsense" },
  ]) {
    expect((await submit(invalid)).status).toBe(400);
  }
  expect((await submit(body, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  authorize.mockResolvedValueOnce({ ok: false, status: 401 });
  expect((await submit(body)).status).toBe(401);
  authorize.mockResolvedValueOnce({ ok: true, actor: { authority: "document_executor_credential" } });
  expect((await submit(body)).status).toBe(403);
  sign.mockReturnValueOnce({});
  expect((await submit(body)).status).toBe(503);
  expect(upstream).not.toHaveBeenCalled();
});

test("retrieves history outside the action queue", async () => {
  expect((await request(base + "/")).status).toBe(200);
  expect(upstream).toHaveBeenCalledWith(expect.stringMatching(/\/skill-candidates$/), expect.anything());
});
