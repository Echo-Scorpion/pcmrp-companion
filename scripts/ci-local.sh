#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${ROOT_DIR}/apps/aerial-book-builder"

cd "${APP_DIR}"

echo "Running lint..."
npm run lint

echo "Running sharded e2e tests..."
for shard in 1 2 3 4; do
  echo "Shard ${shard}/4"
  npm run test:e2e -- --shard="${shard}/4" --retries=2
done

echo "Running burn-in (10 iterations)..."
for i in {1..10}; do
  echo "Burn-in ${i}/10"
  npm run test:e2e -- --retries=0
done

echo "Local CI simulation complete."
