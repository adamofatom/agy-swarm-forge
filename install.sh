#!/usr/bin/env bash
set -euo pipefail

# Install or symlink Swarm Forge into Antigravity's plugins directory.
# Supports: --link, --project (project-local .agents/plugins/swarm-forge), --target=<dir>, --help
# For full cross-platform support (including Windows), prefer: node install.mjs

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
LINK_MODE=0
PROJECT_MODE=0
CUSTOM_TARGET=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --link)
      LINK_MODE=1
      shift
      ;;
    --project)
      PROJECT_MODE=1
      shift
      ;;
    --target=*)
      CUSTOM_TARGET="${1#--target=}"
      if [[ -z "$CUSTOM_TARGET" ]]; then
        echo "[Swarm Forge] Missing value for --target=" >&2
        exit 1
      fi
      shift
      ;;
    --target)
      if [[ $# -lt 2 || "$2" == --* ]]; then
        echo "[Swarm Forge] Missing value for --target" >&2
        exit 1
      fi
      CUSTOM_TARGET="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./install.sh [--link] [--project] [--target=<dir>] [--help]

Options:
  --link            Symlink the repository instead of copying files
  --project         Install into project-local .agents/plugins/swarm-forge
  --target=<dir>    Install into a custom target directory
  --help, -h        Show this help message
EOF
      exit 0
      ;;
    *)
      echo "[Swarm Forge] Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

SCOPE="global"
if [[ -n "$CUSTOM_TARGET" ]]; then
  TARGET_DIR="$CUSTOM_TARGET"
  SCOPE="custom"
elif [[ "$PROJECT_MODE" -eq 1 ]]; then
  TARGET_DIR="$(pwd -P)/.agents/plugins/swarm-forge"
  SCOPE="project"
else
  TARGET_DIR="${HOME}/.gemini/config/plugins/swarm-forge"
fi

# Self-deletion and ancestor guard: never rm -rf REPO_DIR or a directory containing REPO_DIR
if [[ -e "$TARGET_DIR" && ! -L "$TARGET_DIR" ]]; then
  TARGET_REAL="$(cd "$TARGET_DIR" && pwd -P)"
  if [[ "$TARGET_REAL" == "$REPO_DIR" || "$REPO_DIR" == "$TARGET_REAL/"* ]]; then
    echo "[Swarm Forge] Refusing to remove target \"$TARGET_DIR\": it resolves to or contains the source repository \"$REPO_DIR\"." >&2
    exit 1
  fi
fi

mkdir -p "$(dirname "$TARGET_DIR")"

set_exec_bits() {
  local root="$1"
  for rel in \
    "scripts/session_start.sh" \
    "scripts/session_start.mjs" \
    "scripts/detect_env.mjs" \
    "scripts/run_cli_review.mjs" \
    "skills/ts-repo-wiki/scripts/scan_ts_graph.mjs" \
    "skills/ts-repo-wiki/scripts/render_graph_viewer.mjs" \
    "skills/arch-best-practices/scripts/find_gold_repos.mjs" \
    "install.mjs" \
    "install.sh"; do
    if [[ -f "$root/$rel" ]]; then
      chmod +x "$root/$rel"
    fi
  done
}

if [[ "$LINK_MODE" -eq 1 ]]; then
  if [[ -L "$TARGET_DIR" ]]; then
    rm -f "$TARGET_DIR"
  else
    rm -rf "$TARGET_DIR"
  fi
  ln -s "$REPO_DIR" "$TARGET_DIR"
  set_exec_bits "$REPO_DIR"
  echo "[Swarm Forge] Symlinked ($SCOPE) $TARGET_DIR -> $REPO_DIR"
else
  if [[ -L "$TARGET_DIR" ]]; then
    rm -f "$TARGET_DIR"
  else
    rm -rf "$TARGET_DIR"
  fi
  mkdir -p "$TARGET_DIR"
  for entry in \
    "plugin.json" \
    "hooks.json" \
    "package.json" \
    "LICENSE" \
    "README.md" \
    "README.zh-CN.md" \
    "install.mjs" \
    "install.sh" \
    "assets" \
    "rules" \
    "scripts" \
    "skills"; do
    if [[ -e "$REPO_DIR/$entry" ]]; then
      cp -R "$REPO_DIR/$entry" "$TARGET_DIR/"
    fi
  done
  set_exec_bits "$TARGET_DIR"
  echo "[Swarm Forge] Installed ($SCOPE) to $TARGET_DIR"
fi

echo "[Swarm Forge] Validate with: agy plugin validate --strict \"$TARGET_DIR\""
if [[ "$SCOPE" == "global" ]]; then
  echo "[Swarm Forge] Note: Global plugins load across all workspaces. Prefer ./install.sh --project (or node install.mjs --project) for project-local scope."
fi
