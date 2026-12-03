// The dashboard refuses cross-site requests to /api paths by the same rule as the Nexus API (task a2bbf765), so
// a reviewed document in its sandboxed preview frame cannot reach the API route the dashboard serves itself.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

import { refusesCrossSiteApi } from "../cross-site-api";

const require = createRequire(import.meta.url);
const server = require("../../../../server/middleware/cross-site-api-guard.js");

const CASES: Array<[method: string, pathname: string, site: string | null, dest: string | null, refused: boolean]> = [
  ["GET", "/api/token-usage", "cross-site", "image", true],
  ["GET", "/api/token-usage", "cross-site", "iframe", true],
  ["GET", "/api/tasks", "cross-site", "script", true],
  ["POST", "/api/tasks", "cross-site", "iframe", true],
  ["POST", "/api/tasks", "cross-site", "document", true],
  ["GET", "/api/documents/d/comments", "cross-site", "iframe", true],
  ["POST", "/api/documents/d/assets/primary", "cross-site", "empty", true],
  ["GET", "/api/documents/d/assets/primary/extra", "cross-site", "image", true],
  ["GET", "/api/documents/d/raw", "cross-site", "document", false],
  ["GET", "/api/tasks", "cross-site", "document", false],
  ["GET", "/api/documents/d/assets/primary", "cross-site", "image", false],
  ["HEAD", "/api/documents/d/assets/member-2", "cross-site", "video", false],
  ["GET", "/api/documents/d/raw/", "cross-site", "iframe", false],
  ["GET", "/api/token-usage", "same-origin", "empty", false],
  ["POST", "/api/tasks", "same-site", "empty", false],
  ["GET", "/api/token-usage", "none", "document", false],
  ["GET", "/api/token-usage", null, null, false],
];

test("the rule matches the Nexus API's, case by case", () => {
  for (const [method, pathname, site, dest, refused] of CASES) {
    assert.equal(refusesCrossSiteApi({ method, pathname, site, dest }), refused, `${method} ${pathname} ${site} ${dest}`);
    const apiPath = pathname.replace(/^\/api/, "");
    assert.equal(server.refusesCrossSiteApiRequest({ method, path: apiPath, site: site ?? undefined, dest: dest ?? undefined }), refused, `server: ${method} ${pathname} ${site} ${dest}`);
  }
});

test("only /api paths are guarded; the exception is matched exactly and anything else fails closed", () => {
  assert.equal(refusesCrossSiteApi({ method: "GET", pathname: "/documents/d", site: "cross-site", dest: "iframe" }), false);
  assert.equal(refusesCrossSiteApi({ method: "GET", pathname: "/", site: "cross-site", dest: "iframe" }), false);
  assert.equal(refusesCrossSiteApi({ method: "GET", pathname: "/API/token-usage", site: "cross-site", dest: "image" }), true);
  assert.equal(refusesCrossSiteApi({ method: "GET", pathname: "/api", site: "cross-site", dest: "image" }), true);
  assert.equal(refusesCrossSiteApi({ method: "GET", pathname: "/api/Documents/d/raw", site: "cross-site", dest: "iframe" }), true);
  assert.equal(refusesCrossSiteApi({ method: "GET", pathname: "/apix", site: "cross-site", dest: "image" }), false);
});

// The test loader cannot import next/server (an extensionless package subpath), so proxy() itself is exercised on a
// real `next dev` by scripts/document-review-qa/preview-links-browser-check.mjs; here, its wiring.
test("proxy() refuses before passing a request on, with the API's own 403 body", () => {
  const source = readFileSync(new URL("../../proxy.ts", import.meta.url), "utf8");
  assert.match(source, /import \{ refusesCrossSiteApi \} from '@\/lib\/cross-site-api'/);
  const guard = source.indexOf("if (refusesCrossSiteApi({");
  const refusal = source.indexOf("return NextResponse.json({ error: 'Same-origin requests only', code: 'cross_site' }, { status: 403 })");
  const pass = source.indexOf("return NextResponse.next(");
  assert.ok(guard > 0 && refusal > guard && pass > refusal, "the refusal comes before NextResponse.next()");
  for (const field of ["method: request.method", "pathname: request.nextUrl.pathname", "site: request.headers.get('sec-fetch-site')", "dest: request.headers.get('sec-fetch-dest')"]) {
    assert.ok(source.slice(guard, refusal).includes(field), field);
  }
});
