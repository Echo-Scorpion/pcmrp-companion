#!/usr/bin/env bash
set -euo pipefail

BASE_BRANCH="${1:-main}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${ROOT_DIR}/apps/aerial-book-builder"

cd "${ROOT_DIR}"

CHANGED_TESTS="$(git diff --diff-filter=ACMR --name-only "origin/${BASE_BRANCH}...HEAD" | grep -E 'apps/aerial-book-builder/.+\.(spec|test)\.(ts|tsx|js|jsx)$' || true)"

if [[ -z "${CHANGED_TESTS}" ]]; then
  echo "No changed test files detected. Exiting."
  exit 0
fi

echo "Changed tests:"
echo "${CHANGED_TESTS}"

cd "${APP_DIR}"
while IFS= read -r file; do
  rel="${file#apps/aerial-book-builder/}"
  case "${rel}" in
    e2e/*) npm run test:e2e -- "${rel}" --retries=2 ;;
    *) npm run test:unit -- "${rel}" ;;
  esac
done <<< "${CHANGED_TESTS}"

echo "Changed test run complete."
