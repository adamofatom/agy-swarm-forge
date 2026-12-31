#!/usr/bin/env bash
set -euo pipefail

# Keep --project, --link and --target installs on the same guarded upgrade path.
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
exec node "$REPO_DIR/install.mjs" "$@"
