#!/bin/sh
# POSIX wrapper for SessionStart hook.
# Delegates to cross-platform session_start.mjs when node is available,
# with a genuine python3 fallback when node is absent (no jq required).

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"

if command -v node >/dev/null 2>&1; then
  exec node "$SCRIPT_DIR/session_start.mjs"
fi

if command -v python3 >/dev/null 2>&1; then
  exec python3 - <<'PY'
import json
import os
import re
import sys

TSCONFIG_RE = re.compile(r"^tsconfig(?:\.[^.]+)*\.json$", re.IGNORECASE)
TS_EXT_RE = re.compile(r"\.(?:[cm]?ts|tsx)$", re.IGNORECASE)
DTS_RE = re.compile(r"\.d\.(?:[cm]?ts)$", re.IGNORECASE)
TS_DEPS = ("typescript", "tsx", "ts-node")


def has_ts_files(directory):
    try:
        for entry in os.scandir(directory):
            if entry.is_file() and TS_EXT_RE.search(entry.name) and not DTS_RE.search(entry.name):
                return True
    except OSError:
        return False
    return False


def is_genuine_ts_repo(ws):
    if not os.path.isdir(ws):
        return False
    try:
        for entry in os.scandir(ws):
            if entry.is_file():
                if TSCONFIG_RE.match(entry.name):
                    return True
                if TS_EXT_RE.search(entry.name) and not DTS_RE.search(entry.name):
                    return True
    except OSError:
        return False

    pkg_path = os.path.join(ws, "package.json")
    if os.path.isfile(pkg_path):
        try:
            with open(pkg_path, "r", encoding="utf-8") as fh:
                pkg = json.load(fh)
            for field in ("dependencies", "devDependencies", "peerDependencies"):
                deps = pkg.get(field)
                if isinstance(deps, dict) and any(k in deps for k in TS_DEPS):
                    return True
        except Exception:
            pass

    for sub in ("src", "app"):
        sub_dir = os.path.join(ws, sub)
        if os.path.isdir(sub_dir) and has_ts_files(sub_dir):
            return True
    return False


def main():
    raw = sys.stdin.read()
    if not raw or not raw.strip():
        print("{}")
        return
    try:
        payload = json.loads(raw)
    except Exception:
        print("{}")
        return

    candidates = []
    if isinstance(payload, dict):
        wp = payload.get("workspacePaths")
        if isinstance(wp, list):
            for item in wp:
                if isinstance(item, str) and item.strip():
                    candidates.append(item.strip())
        if not candidates:
            cwd = payload.get("cwd")
            if isinstance(cwd, str) and cwd.strip():
                candidates.append(cwd.strip())

    seen = set()
    workspaces = []
    for raw_path in candidates:
        resolved = os.path.abspath(raw_path)
        if os.path.isdir(resolved) and resolved not in seen:
            seen.add(resolved)
            workspaces.append(resolved)

    if not workspaces:
        print("{}")
        return

    home = os.path.expanduser("~")
    has_global_cfg = os.path.isfile(os.path.join(home, ".gemini", "config", "swarm-forge.json"))
    multi = len(workspaces) > 1
    notices = []

    for ws in workspaces:
        label = f"[{os.path.basename(ws)}] " if multi else ""
        if os.path.isfile(os.path.join(ws, ".agents", "swarm-forge.json")):
            cfg_tag = ".agents/swarm-forge.json"
        elif has_global_cfg:
            cfg_tag = "~/.gemini/config/swarm-forge.json"
        else:
            cfg_tag = "none"

        if os.path.isfile(os.path.join(ws, ".agents", "wiki", "INDEX.md")):
            notices.append(
                f"{label}Wiki: .agents/wiki/INDEX.md, PITFALLS.md, _generated/COMPONENT_INDEX.md | ModelConfig: {cfg_tag}"
            )
        elif is_genuine_ts_repo(ws):
            notices.append(
                f"{label}TS repo uninitialized (.agents/wiki/ missing) | ModelConfig: {cfg_tag} | Run ts-repo-wiki on first multi-file task."
            )

    if not notices:
        print("{}")
        return

    msg = "[Swarm Forge] " + " ; ".join(notices)
    print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": msg}}]}))


if __name__ == "__main__":
    main()
PY
fi

printf '{}\n'
