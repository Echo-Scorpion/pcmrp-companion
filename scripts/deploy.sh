#!/usr/bin/env bash
# deploy.sh — PCMRP Companion Suite deployment script
#
# Automates the 5-phase PostgreSQL rollout. Each invocation advances to
# the next phase or verifies the current phase status.
#
# Usage:
#   ./deploy.sh status              # Show current deployment phase
#   ./deploy.sh phase1              # Install & configure PostgreSQL
#   ./deploy.sh phase2 <user>       # Deploy to first user
#   ./deploy.sh phase3 <user>       # Add second user
#   ./deploy.sh phase4 <user>       # Add third user
#   ./deploy.sh phase5              # Decommission SQLite fallback
#   ./deploy.sh rollback            # Roll back to SQLite mode
#   ./deploy.sh validate            # Run validation checks
#
# Environment variables:
#   PCMRP_PG_HOST     - PostgreSQL host (default: localhost)
#   PCMRP_PG_PORT     - PostgreSQL port (default: 5432)
#   PCMRP_PG_DBNAME   - Database name (default: pcmrp)
#   PCMRP_PG_USER     - Database user (default: pcmrp)
#   PCMRP_PG_PASSWORD  - Database password
#   PCMRP_DEPLOY_DIR  - App deployment directory
#
# This legacy helper requires a separately authorized local environment.

set -euo pipefail

# ── Configuration ───────────────────────────────────────────────
PG_HOST="${PCMRP_PG_HOST:-localhost}"
PG_PORT="${PCMRP_PG_PORT:-5432}"
PG_DBNAME="${PCMRP_PG_DBNAME:-pcmrp}"
PG_USER="${PCMRP_PG_USER:-pcmrp}"
PG_PASSWORD="${PCMRP_PG_PASSWORD:-}"
DEPLOY_DIR="${PCMRP_DEPLOY_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
STATE_FILE="${DEPLOY_DIR}/data/.deploy-state"
BACKUP_DIR="${DEPLOY_DIR}/data/backups"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"

CONNINFO="host=${PG_HOST} port=${PG_PORT} dbname=${PG_DBNAME} user=${PG_USER}"
if [ -n "${PG_PASSWORD}" ]; then
    export PGPASSWORD="${PG_PASSWORD}"
fi

# ── Helpers ─────────────────────────────────────────────────────
log() { echo "[$(date -Iseconds)] $*"; }
err() { echo "[$(date -Iseconds)] ERROR: $*" >&2; }

get_phase() {
    if [ -f "${STATE_FILE}" ]; then
        cat "${STATE_FILE}"
    else
        echo "0"
    fi
}

set_phase() {
    mkdir -p "$(dirname "${STATE_FILE}")"
    echo "$1" > "${STATE_FILE}"
    log "Deployment phase set to: $1"
}

check_pg_connection() {
    psql -h "${PG_HOST}" -p "${PG_PORT}" -U "${PG_USER}" -d "${PG_DBNAME}" \
        -c "SELECT 1" > /dev/null 2>&1
}

check_pg_installed() {
    command -v psql > /dev/null 2>&1
}

count_active_users() {
    psql -h "${PG_HOST}" -p "${PG_PORT}" -U "${PG_USER}" -d "${PG_DBNAME}" \
        -t -A -c "SELECT COUNT(*) FROM users WHERE is_active = TRUE" 2>/dev/null || echo "0"
}

run_validation() {
    local failures=0
    log "Running validation checks..."

    # 1. PostgreSQL reachable
    if check_pg_connection; then
        log "  [PASS] PostgreSQL connection"
    else
        err "  [FAIL] PostgreSQL connection"
        failures=$((failures + 1))
    fi

    # 2. Schema migrations applied
    if check_pg_connection; then
        local migration_count
        migration_count=$(psql -h "${PG_HOST}" -p "${PG_PORT}" -U "${PG_USER}" \
            -d "${PG_DBNAME}" -t -A \
            -c "SELECT COUNT(*) FROM schema_migrations" 2>/dev/null || echo "0")
        if [ "${migration_count}" -ge 1 ]; then
            log "  [PASS] Schema migrations (${migration_count} applied)"
        else
            err "  [FAIL] Schema migrations (none applied)"
            failures=$((failures + 1))
        fi
    fi

    # 3. Backup script exists
    if [ -f "${SCRIPTS_DIR}/pg_backup.sh" ]; then
        log "  [PASS] Backup script present"
    else
        err "  [FAIL] Backup script missing (${SCRIPTS_DIR}/pg_backup.sh)"
        failures=$((failures + 1))
    fi

    # 4. Backup directory writable
    mkdir -p "${BACKUP_DIR}" 2>/dev/null || true
    if [ -w "${BACKUP_DIR}" ]; then
        log "  [PASS] Backup directory writable (${BACKUP_DIR})"
    else
        err "  [FAIL] Backup directory not writable (${BACKUP_DIR})"
        failures=$((failures + 1))
    fi

    # 5. Active user count
    if check_pg_connection; then
        local user_count
        user_count=$(count_active_users)
        log "  [INFO] Active users: ${user_count}"
    fi

    if [ "${failures}" -eq 0 ]; then
        log "Validation passed (all checks OK)"
    else
        err "Validation failed (${failures} check(s) failed)"
    fi
    return "${failures}"
}

# ── Commands ────────────────────────────────────────────────────

cmd_status() {
    local phase
    phase=$(get_phase)
    log "Current deployment phase: ${phase}"
    case "${phase}" in
        0) log "  Not started. Run: deploy.sh phase1" ;;
        1) log "  PostgreSQL installed. Run: deploy.sh phase2 <user>" ;;
        2) log "  Single-user validation. Run: deploy.sh phase3 <user> after 2-3 days" ;;
        3) log "  Two-user validation. Run: deploy.sh phase4 <user> after 2-3 days" ;;
        4) log "  Full team (3 users). Run: deploy.sh phase5 after stable period" ;;
        5) log "  Complete. SQLite fallback decommissioned." ;;
        *) log "  Unknown phase: ${phase}" ;;
    esac

    if check_pg_connection; then
        log "  PostgreSQL: CONNECTED"
        local users
        users=$(count_active_users)
        log "  Active users: ${users}"
    else
        log "  PostgreSQL: NOT CONNECTED"
    fi
}

cmd_phase1() {
    log "=== Phase 1: Install & Configure PostgreSQL ==="
    local phase
    phase=$(get_phase)
    if [ "${phase}" -ge 1 ]; then
        log "Phase 1 already complete (current phase: ${phase})"
        return 0
    fi

    # Check PostgreSQL is installed
    if ! check_pg_installed; then
        err "PostgreSQL client (psql) not found. Install PostgreSQL 16+ first."
        echo "See the local deployment procedure for your installation."
        return 1
    fi

    # Check connection
    if ! check_pg_connection; then
        err "Cannot connect to PostgreSQL at ${PG_HOST}:${PG_PORT}."
        err "Ensure the server is running and the database '${PG_DBNAME}' exists."
        err ""
        err "Quick setup:"
        err "  sudo -u postgres createuser -P ${PG_USER}"
        err "  sudo -u postgres createdb -O ${PG_USER} ${PG_DBNAME}"
        return 1
    fi

    log "PostgreSQL connection verified"

    # Set up backup cron
    mkdir -p "${BACKUP_DIR}"
    log "Backup directory: ${BACKUP_DIR}"

    # Run initial backup
    if [ -f "${SCRIPTS_DIR}/pg_backup.sh" ]; then
        log "Running initial backup..."
        bash "${SCRIPTS_DIR}/pg_backup.sh" "${BACKUP_DIR}" || true
    fi

    # Write connection string for the app
    local env_file="${DEPLOY_DIR}/data/.pg-conninfo"
    echo "${CONNINFO}" > "${env_file}"
    log "Connection info written to ${env_file}"

    set_phase 1
    log "=== Phase 1 complete ==="
    log "Next: deploy.sh phase2 <user>"
}

cmd_phase2() {
    local user_name="${1:-}"
    if [ -z "${user_name}" ]; then
        err "Usage: deploy.sh phase2 <display_name>"
        return 1
    fi

    log "=== Phase 2: Deploy to ${user_name} (single-user validation) ==="
    local phase
    phase=$(get_phase)
    if [ "${phase}" -lt 1 ]; then
        err "Phase 1 not complete. Run: deploy.sh phase1"
        return 1
    fi
    if [ "${phase}" -ge 2 ]; then
        log "Phase 2 already complete (current phase: ${phase})"
        return 0
    fi

    if ! check_pg_connection; then
        err "PostgreSQL not reachable. Fix connectivity first."
        return 1
    fi

    # The app's migration wizard handles schema creation and data migration.
    # Just verify the user can be created.
    log "First user '${user_name}' will be created via the app's User Management."
    log ""
    log "Next steps:"
    log "  1. Launch the app with PCMRP_PG_CONNINFO set"
    log "  2. The migration wizard will run automatically"
    log "  3. Go to Admin > Users > Add '${user_name}'"
    log "  4. Use the app normally for 2-3 days"
    log "  5. When stable, run: deploy.sh phase3 <next_user>"

    set_phase 2
    log "=== Phase 2 complete ==="
}

cmd_phase3() {
    local user_name="${1:-}"
    if [ -z "${user_name}" ]; then
        err "Usage: deploy.sh phase3 <display_name>"
        return 1
    fi

    log "=== Phase 3: Add ${user_name} (two-user validation) ==="
    local phase
    phase=$(get_phase)
    if [ "${phase}" -lt 2 ]; then
        err "Phase 2 not complete. Run: deploy.sh phase2 <user>"
        return 1
    fi
    if [ "${phase}" -ge 3 ]; then
        log "Phase 3 already complete (current phase: ${phase})"
        return 0
    fi

    if ! check_pg_connection; then
        err "PostgreSQL not reachable. Fix connectivity first."
        return 1
    fi

    log "Second user '${user_name}' will be added via Admin > Users."
    log ""
    log "Next steps:"
    log "  1. Go to Admin > Users > Add '${user_name}'"
    log "  2. Both users work concurrently for 2-3 days"
    log "  3. Verify: overrides sync, schedule updates visible, no conflicts"
    log "  4. When stable, run: deploy.sh phase4 <next_user>"

    set_phase 3
    log "=== Phase 3 complete ==="
}

cmd_phase4() {
    local user_name="${1:-}"
    if [ -z "${user_name}" ]; then
        err "Usage: deploy.sh phase4 <display_name>"
        return 1
    fi

    log "=== Phase 4: Add ${user_name} (full team) ==="
    local phase
    phase=$(get_phase)
    if [ "${phase}" -lt 3 ]; then
        err "Phase 3 not complete. Run: deploy.sh phase3 <user>"
        return 1
    fi
    if [ "${phase}" -ge 4 ]; then
        log "Phase 4 already complete (current phase: ${phase})"
        return 0
    fi

    if ! check_pg_connection; then
        err "PostgreSQL not reachable. Fix connectivity first."
        return 1
    fi

    log "Third user '${user_name}' will be added via Admin > Users."
    log ""
    log "Next steps:"
    log "  1. Go to Admin > Users > Add '${user_name}'"
    log "  2. All 3 users work concurrently for 1 week"
    log "  3. Verify: all features work, no data loss, backups running"
    log "  4. When stable, run: deploy.sh phase5"

    set_phase 4
    log "=== Phase 4 complete ==="
}

cmd_phase5() {
    log "=== Phase 5: Decommission SQLite fallback ==="
    local phase
    phase=$(get_phase)
    if [ "${phase}" -lt 4 ]; then
        err "Phase 4 not complete. Run: deploy.sh phase4 <user>"
        return 1
    fi
    if [ "${phase}" -ge 5 ]; then
        log "Phase 5 already complete."
        return 0
    fi

    if ! check_pg_connection; then
        err "PostgreSQL not reachable. Cannot decommission SQLite while PG is down!"
        return 1
    fi

    run_validation || {
        err "Validation failed. Fix issues before decommissioning SQLite."
        return 1
    }

    local user_count
    user_count=$(count_active_users)
    if [ "${user_count}" -lt 3 ]; then
        err "Only ${user_count} active users. Expected 3 for full deployment."
        err "Add remaining users before decommissioning SQLite."
        return 1
    fi

    log "All validations passed. SQLite fallback is no longer needed."
    log ""
    log "The app still keeps local SQLite for local_config keys (E10-S8)."
    log "Shared data is exclusively in PostgreSQL now."

    set_phase 5
    log "=== Phase 5 complete. Deployment finished. ==="
}

cmd_rollback() {
    log "=== Rollback: Reverting to SQLite mode ==="

    # Take a backup first if PG is still reachable
    if check_pg_connection; then
        log "Taking backup before rollback..."
        if [ -f "${SCRIPTS_DIR}/pg_backup.sh" ]; then
            bash "${SCRIPTS_DIR}/pg_backup.sh" "${BACKUP_DIR}" || true
        fi
    fi

    # Remove the connection string file so the app starts in SQLite mode
    local env_file="${DEPLOY_DIR}/data/.pg-conninfo"
    if [ -f "${env_file}" ]; then
        mv "${env_file}" "${env_file}.rollback-$(date +%Y%m%d_%H%M%S)"
        log "Moved ${env_file} to backup"
    fi

    # Reset deployment phase
    set_phase 0

    log ""
    log "Rollback complete. The app will use SQLite on next launch."
    log "PostgreSQL data is preserved — restore by running phase1 again."
    log ""
    log "If the app is currently running, restart it to pick up the change."
    log "The E10-S5 graceful downtime handler will detect PG is unreachable"
    log "and automatically fall back to SQLite."
}

cmd_validate() {
    run_validation
}

# ── Main ────────────────────────────────────────────────────────
case "${1:-help}" in
    status)   cmd_status ;;
    phase1)   cmd_phase1 ;;
    phase2)   cmd_phase2 "${2:-}" ;;
    phase3)   cmd_phase3 "${2:-}" ;;
    phase4)   cmd_phase4 "${2:-}" ;;
    phase5)   cmd_phase5 ;;
    rollback) cmd_rollback ;;
    validate) cmd_validate ;;
    help|--help|-h)
        echo "Usage: deploy.sh <command> [args]"
        echo ""
        echo "Commands:"
        echo "  status              Show current deployment phase"
        echo "  phase1              Install & configure PostgreSQL"
        echo "  phase2 <user>       Deploy to first user"
        echo "  phase3 <user>       Add second user"
        echo "  phase4 <user>       Add third user"
        echo "  phase5              Decommission SQLite fallback"
        echo "  rollback            Roll back to SQLite mode"
        echo "  validate            Run validation checks"
        echo ""
        echo "See the local deployment procedure for your installation."
        ;;
    *)
        err "Unknown command: $1"
        err "Run: deploy.sh help"
        exit 1
        ;;
esac
