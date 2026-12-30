#!/usr/bin/env bash
# pg_backup.sh — Automated PostgreSQL backup with 30-day retention
#
# Usage:
#   ./pg_backup.sh [backup_dir]
#
# Environment variables:
#   PGHOST     - PostgreSQL host (default: localhost)
#   PGPORT     - PostgreSQL port (default: 5432)
#   PGDATABASE - Database name (default: pcmrp)
#   PGUSER     - Database user (default: pcmrp)
#   PGPASSWORD - Database password (or use .pgpass)
#
# Cron example (daily at 2 AM):
#   0 2 * * * /path/to/scripts/pg_backup.sh /path/to/backups >> /var/log/pcmrp-backup.log 2>&1
#
# The script:
#   1. Runs pg_dump with custom format (compressed)
#   2. Records backup timestamp in shared_config table
#   3. Removes backups older than 30 days

set -euo pipefail

BACKUP_DIR="${1:-/var/backups/pcmrp}"
RETENTION_DAYS=30
DB_NAME="${PGDATABASE:-pcmrp}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="${BACKUP_DIR}/pcmrp_${TIMESTAMP}.dump"

# Ensure backup directory exists
mkdir -p "${BACKUP_DIR}"

echo "[$(date -Iseconds)] Starting backup of ${DB_NAME}..."

# Run pg_dump with custom format (compressed, supports pg_restore)
pg_dump \
    --format=custom \
    --compress=6 \
    --file="${BACKUP_FILE}" \
    "${DB_NAME}"

BACKUP_SIZE=$(stat --printf="%s" "${BACKUP_FILE}" 2>/dev/null || stat -f%z "${BACKUP_FILE}" 2>/dev/null || echo "unknown")
echo "[$(date -Iseconds)] Backup complete: ${BACKUP_FILE} (${BACKUP_SIZE} bytes)"

# Record backup timestamp in database
ISO_TIMESTAMP=$(date -Iseconds)
psql "${DB_NAME}" -c "
    INSERT INTO shared_config (key, value)
    VALUES ('last_backup_at', '${ISO_TIMESTAMP}')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
" 2>/dev/null || echo "[WARN] Could not record backup timestamp in database"

# Remove old backups (older than RETENTION_DAYS)
DELETED=0
if [ -d "${BACKUP_DIR}" ]; then
    while IFS= read -r -d '' old_file; do
        rm -f "${old_file}"
        DELETED=$((DELETED + 1))
        echo "[$(date -Iseconds)] Deleted old backup: ${old_file}"
    done < <(find "${BACKUP_DIR}" -name "pcmrp_*.dump" -mtime "+${RETENTION_DAYS}" -print0 2>/dev/null)
fi

echo "[$(date -Iseconds)] Cleanup complete. Removed ${DELETED} old backup(s)."
echo "[$(date -Iseconds)] Backup finished successfully."
