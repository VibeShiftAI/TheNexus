// Exercise the startup hook in a disposable owner/worktree layout.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dashboard = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(dashboard, "scripts");
const hook = "scripts/check-contract-freshness.mjs";
const contractRequire = createRequire(path.join(dashboard, "node_modules/@praxis/contract/package.json"));

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "contract-start-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const owner = path.join(root, "TheNexus/dashboard");
  const source = path.join(root, "nexus-shared");
  const installed = path.join(owner, "node_modules/@praxis/contract");
  fs.cpSync(scripts, path.join(owner, "scripts"), { recursive: true });
  write(path.join(owner, "package.json"), '{"name":"dashboard"}');
  write(path.join(owner, "package-lock.json"), '{"name":"dashboard","lockfileVersion":3}');
  const manifest = {
    name: "@praxis/contract", version: "0.2.0", main: "./dist/index.js",
    exports: { ".": "./dist/index.js", "./reports": "./dist/reports.mjs" },
    dependencies: { zod: "^3.23.8" }, files: ["src", "dist"],
  };
  write(path.join(source, "package.json"), JSON.stringify(manifest));
  write(path.join(source, "src/index.ts"), "export {};");
  write(path.join(source, "dist/index.js"), 'module.exports = require("zod/package.json").version;');
  write(path.join(source, "dist/reports.mjs"), 'export default "old report";');
  fs.cpSync(source, installed, { recursive: true });
  fs.cpSync(path.dirname(contractRequire.resolve("zod/package.json")),
    path.join(installed, "node_modules/zod"), { recursive: true });
  write(path.join(owner, "node_modules/zod/package.json"), '{"name":"zod","version":"4.0.0"}');
  write(path.join(source, "dist/reports.mjs"), 'export default "new report";');
  return { root, owner, source, installed, manifest };
}

function run(cwd, args = []) {
  const child = spawnSync(process.execPath, [hook, ...args], { cwd, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout + child.stderr;
}

function load(cwd) {
  return execFileSync(process.execPath, ["--input-type=module", "-e",
    'import zodVersion from "@praxis/contract"; import report from "@praxis/contract/reports"; console.log(zodVersion, report)'],
  { cwd, encoding: "utf8" }).trim();
}

// Directory mtimes catch staging and cleanup even if the final bytes are identical.
function snapshot(dir) {
  return ["", ...fs.readdirSync(dir, { recursive: true }).sort()].map(name => {
    const stat = fs.statSync(path.join(dir, name), { bigint: true });
    return [name, stat.ino, stat.mtimeNs, stat.size];
  });
}

test("prestart refreshes a reports-only change, preserves nested zod, then writes nothing", t => {
  const { owner } = fixture(t);
  const manifests = ["package.json", "package-lock.json"].map(file => path.join(owner, file));
  const before = manifests.map(file => fs.readFileSync(file));
  assert.match(load(owner), /^3\..* old report$/);
  run(owner);
  assert.match(load(owner), /^3\..* new report$/);
  const afterRefresh = snapshot(owner);
  run(owner);
  assert.deepEqual(snapshot(owner), afterRefresh);
  assert.deepEqual(manifests.map(file => fs.readFileSync(file)), before);
});

test("a linked worktree with its own changed contract only warns", t => {
  const { owner, source, root } = fixture(t);
  const worktree = path.join(root, "worktree/TheNexus/dashboard");
  fs.cpSync(scripts, path.join(worktree, "scripts"), { recursive: true });
  fs.symlinkSync(path.join(owner, "node_modules"), path.join(worktree, "node_modules"), "dir");
  fs.cpSync(source, path.join(root, "worktree/nexus-shared"), { recursive: true });
  const before = snapshot(owner);
  const message = run(worktree);
  assert.match(message, /installed copy differs/);
  assert.match(message, /linked installation/);
  assert.deepEqual(snapshot(owner), before);
  // The legacy comparison argument must never install a worktree build either.
  assert.match(run(owner, [path.join(root, "worktree/nexus-shared")]), /own sibling/);
  assert.deepEqual(snapshot(owner), before);
  assert.match(load(owner), /old report$/);
});

test("a linked worktree without a sibling compares the owner's copy to the owner's build", t => {
  const { owner, source, installed, root } = fixture(t);
  const worktree = path.join(root, "worktree/TheNexus/dashboard");
  fs.cpSync(scripts, path.join(worktree, "scripts"), { recursive: true });
  fs.symlinkSync(path.join(owner, "node_modules"), path.join(worktree, "node_modules"), "dir");
  const before = snapshot(owner);
  const message = run(worktree);
  assert.ok(message.includes(`installed copy differs from ${path.join(source, "dist")}`), message);
  assert.ok(message.includes(`Continuing with the installed copy at ${installed}`), message);
  assert.deepEqual(snapshot(owner), before);
  assert.match(load(owner), /old report$/);
  run(owner);
  const matching = snapshot(owner);
  assert.ok(run(worktree).includes(`matches ${path.join(source, "dist")}`));
  assert.deepEqual(snapshot(owner), matching);
});

test("a reader crossing the swap can still import the previous build's chunk", async t => {
  const { owner, source, installed } = fixture(t);
  const reports = path.join(installed, "dist/reports.mjs");
  write(reports, 'export const read = () => import("./chunk-before.mjs");');
  write(path.join(installed, "dist/chunk-before.mjs"), 'export default "previous chunk";');
  const previous = await import(reports);
  run(owner);
  assert.match(load(owner), /new report$/);
  assert.equal((await previous.read()).default, "previous chunk");
  const before = snapshot(installed);
  run(owner);
  assert.deepEqual(snapshot(installed), before);
  write(path.join(source, "dist/reports.mjs"), 'export default "third report";');
  run(owner);
  assert.equal(fs.existsSync(path.join(installed, "dist/chunk-before.mjs")), false);
});

test("a broken new entry point fails during staging and startup keeps the loadable old copy", t => {
  const { owner, installed, source } = fixture(t);
  write(path.join(source, "dist/reports.mjs"), 'import "./missing-chunk.mjs";');
  const before = snapshot(installed);
  const message = run(owner);
  assert.match(message, /missing-chunk/);
  assert.ok(message.includes(installed), message);
  assert.deepEqual(snapshot(installed), before);
  assert.match(load(owner), /old report$/);
});

test("dependency drift and an unbuilt source edit have distinct diagnostics", t => {
  const { owner, installed, source, manifest } = fixture(t);
  manifest.dependencies.zod = "^4.0.0";
  write(path.join(source, "package.json"), JSON.stringify(manifest));
  const before = snapshot(installed);
  assert.match(run(owner), /dependencies/i);
  assert.deepEqual(snapshot(installed), before);
  write(path.join(source, "package.json"), fs.readFileSync(path.join(installed, "package.json")));
  run(owner);
  const built = snapshot(installed);
  write(path.join(source, "src/index.ts"), "export const unbuilt = true;");
  const future = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(source, "src/index.ts"), future, future);
  assert.match(run(owner), /src.*newer|source.*newer/i);
  assert.deepEqual(snapshot(installed), built);
});
