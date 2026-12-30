#!/usr/bin/env bash
set -euo pipefail

ITERATIONS="${1:-10}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${ROOT_DIR}/apps/aerial-book-builder"

cd "${APP_DIR}"

echo "Running burn-in for ${ITERATIONS} iterations..."
for i in $(seq 1 "${ITERATIONS}"); do
  echo "Iteration ${i}/${ITERATIONS}"
  npm run test:e2e -- --retries=0
done

echo "Burn-in complete."
