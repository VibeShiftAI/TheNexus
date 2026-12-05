"""Refresh npm's local package copy before Next starts. Invoked by the Node hook."""
import ctypes
import fcntl
from itertools import chain
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


DASHBOARD = Path(__file__).resolve().parent.parent
INSTALLED = DASHBOARD / "node_modules/@praxis/contract"
SOURCE = DASHBOARD.parent.parent / "nexus-shared"
# Files carried for a reader which opened the previous entry point before the swap.
RETAINED = ".dashboard-previous-files.json"


def warn(message):
    print(f"[contract-freshness] {message}", file=sys.stderr, flush=True)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def tree_files(folder):
    for path in chain([folder], folder.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"unexpected symlink in package payload: {path}")
        if path.is_file():
            yield path.relative_to(folder.parent), path.read_bytes()


def build_files(root):
    return {Path("package.json"): (root / "package.json").read_bytes(),
            **dict(tree_files(root / "dist"))}


def exchange(staged, installed):
    # Node's rename cannot replace a populated directory. Both kernels offer a
    # single syscall exchanging two names. Never fall back to two renames.
    libc = ctypes.CDLL(None, use_errno=True)
    paths = os.fsencode(staged), os.fsencode(installed)
    if sys.platform == "darwin":
        result = libc.renamex_np(*paths, 0x2)  # Darwin stdio.h: RENAME_SWAP
    elif sys.platform.startswith("linux"):
        # The directory descriptors are ignored for absolute paths (renameat2).
        result = libc.renameat2(-1, paths[0], -1, paths[1], 2)  # linux/fs.h: RENAME_EXCHANGE
    else:
        raise OSError(f"atomic directory exchange unavailable on {sys.platform}")
    if result != 0:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))


def entry_paths(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for child in value.values():
            yield from entry_paths(child)
    elif isinstance(value, list):
        for child in value:
            yield from entry_paths(child)


def validate(staged, manifest):
    entries = set(entry_paths([manifest.get(key) for key in ("main", "module", "types", "exports")]))
    for entry in entries:
        path = (staged / entry).resolve()
        if staged not in path.parents or not path.is_file():
            raise ValueError(f"incomplete contract build: {entry} missing")
    # Import the actual CJS and ESM entry points from the staged package, with
    # npm's nested (or hoisted) zod in scope. A missing chunk fails before swap.
    probe = """
      import { createRequire } from 'node:module';
      import { pathToFileURL } from 'node:url';
      import { resolve } from 'node:path';
      try {
        const require = createRequire(resolve('package.json'));
        const version = require('zod/package.json').version;
        // @praxis/contract declares zod ^3.23.8.
        if (!version.startsWith('3.')) throw Error('contract resolved zod ' + version);
        for (const entry of process.argv.slice(1)) await import(pathToFileURL(resolve(entry)));
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    """
    runtime = sorted(entry for entry in entries if entry.endswith((".js", ".mjs", ".cjs")))
    if not runtime:
        raise ValueError("contract has no JavaScript entry point")
    # Ten probes against the real build with nested zod on macOS (2026-12-05)
    # took at most 0.082s. Allow ~60x that under load, so Python can clean up.
    result = subprocess.run([sys.argv[1], "--input-type=module", "-e", probe, *runtime],
                            cwd=staged, capture_output=True, text=True, timeout=5)
    if result.returncode != 0:
        raise ValueError(f"staged contract failed to load: {result.stderr.strip()}")


def refresh():
    source = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else SOURCE
    read_only = None
    actual = INSTALLED.resolve()
    if actual != INSTALLED:
        read_only = f"linked installation belongs to another checkout ({actual})"
        owner_modules = actual.parent.parent  # node_modules/@praxis/contract
        if len(sys.argv) == 2 and not source.exists() and owner_modules.name == "node_modules":
            owner_dashboard = owner_modules.parent
            source = owner_dashboard.parent.parent / "nexus-shared"
    elif Path.cwd() != DASHBOARD or source.resolve() != SOURCE:
        read_only = f"only {DASHBOARD} can refresh from its own sibling {SOURCE}"
    if not INSTALLED.is_dir():
        raise ValueError("contract is missing; run npm install in the dashboard")
    dist = source / "dist"
    if read_only and not (dist / "index.js").is_file():
        raise ValueError(f"{read_only}; no sibling build at {dist} to compare")
    built_at = (dist / "index.js").stat().st_mtime_ns
    src = source / "src"
    # Directory mtimes catch deletions and renames as well as new files.
    if any(p.stat().st_mtime_ns > built_at for p in chain([src], src.rglob("*"))):
        warn(f"{src} is newer than dist. Rebuild nexus-shared to pick up those edits.")
    wanted = build_files(source)
    installed = build_files(INSTALLED)
    if (INSTALLED / RETAINED).exists():
        for name in read_json(INSTALLED / RETAINED):
            installed.pop(Path(name), None)
    if wanted == installed:
        if actual != INSTALLED:
            print(f"[contract-freshness] Linked copy at {actual} matches {dist}.")
        return
    if read_only:
        raise ValueError(f"installed copy differs from {dist}; {read_only}")
    manifest = json.loads(wanted[Path("package.json")])
    old_manifest = json.loads(installed[Path("package.json")])
    dep_fields = ("dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta",
                  "bundleDependencies", "bundledDependencies")
    if any(manifest.get(key) != old_manifest.get(key) for key in dep_fields):
        raise ValueError("contract dependencies changed; reinstall the dashboard dependency with npm")
    if set(manifest.get("files", [])) != {"dist", "src"} or manifest["name"] != "@praxis/contract":
        raise ValueError("contract package layout changed; reinstall with npm")
    record = dist / ".build-files.json"
    if record.exists():
        build = read_json(record)
        if "keep" in build or any(not (dist / name).is_file() for name in build["files"]):
            raise ValueError("sibling build installation is incomplete")

    with tempfile.TemporaryDirectory(prefix=".refresh-contract-", dir=INSTALLED.parent) as temp:
        staged = Path(temp) / "contract"
        for name, content in chain(wanted.items(), tree_files(src)):
            target = staged / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        modules = INSTALLED / "node_modules"
        if modules.exists():
            shutil.copytree(modules, staged / "node_modules", symlinks=True)
        validate(staged, manifest)

        # Like nexus-shared/install-build, keep the preceding build's chunks
        # available to in-flight readers. Drop those carried by an earlier swap.
        retained = []
        for name in installed.keys() - wanted.keys():
            if name.parts[0] == "dist" and name.name.startswith(("chunk-", "index-")):
                target = staged / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(installed[name])
                retained.append(str(name))
        (staged / RETAINED).write_text(json.dumps(sorted(retained)), encoding="utf-8")
        if build_files(source) != wanted:
            raise ValueError("sibling contract changed during refresh; retry at next start")
        exchange(staged, INSTALLED)
        print(f"[contract-freshness] Refreshed {INSTALLED} from {dist}.", flush=True)


if __name__ == "__main__":
    try:
        # Lock the dashboard directory itself: simultaneous dev/build starts
        # cannot publish out of order, and a matching run creates no lockfile.
        directory = os.open(DASHBOARD, os.O_RDONLY)
        try:
            fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
            refresh()
        finally:
            os.close(directory)
    except Exception as error:
        warn(f"Refresh skipped: {error}. Continuing with the installed copy at {INSTALLED.resolve()}.")
