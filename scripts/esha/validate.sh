#!/usr/bin/env bash
# Run from any directory. No signing material is needed for validation.
set -euo pipefail
export FLUTTER_SUPPRESS_ANALYTICS=true

ESHA_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ESHA_REPO_ROOT/apps/esha"

python3 "$ESHA_REPO_ROOT/scripts/esha/check_source.py"
flutter --suppress-analytics --no-version-check pub get --enforce-lockfile
# Show actionable diffs in CI, while preserving the checkout and running all
# independent checks. Any failed check still prevents artifact generation.
failed=0
if ! dart --suppress-analytics format --output=none --set-exit-if-changed lib test; then
  failed=1
  while IFS= read -r -d '' file; do
    diff -u "$file" <(dart --suppress-analytics format --output=show --summary=none "$file") || true
  done < <(find lib test -name '*.dart' -print0)
fi
flutter --suppress-analytics --no-version-check analyze --no-pub || failed=1
flutter --suppress-analytics --no-version-check test --no-pub --reporter expanded || failed=1
exit "$failed"
