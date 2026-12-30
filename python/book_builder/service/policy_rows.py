"""Short-lived verification receipts for immutable PostgreSQL policy versions.

This is a cache key, never a revision, public identifier or authorization.
An UPDATE creates a different tuple even when it leaves both revision and
declared digest unchanged. Include the physical relation and server lifetime
so a rewrite or restart also invalidates prior evidence.

xmin alone wraps. Use a receipt only when the writer's low 32 bits in the
current xid8 epoch precede the oldest active transaction. No later change can
reuse that writer within this epoch. If ambiguous (including a transaction
still visible to the horizon), return SQL NULL and verify the payload in full.
"""

# p is always the service-owned policy_versions relation. Application queries
# still select the exact revision and check current permissions independently.
VERIFIED_ROW_KEY = """
CASE WHEN p.xmin::text::bigint >= 3
 AND ((pg_snapshot_xmax(pg_current_snapshot())::text::bigint >> 32) << 32)
     + p.xmin::text::bigint < pg_snapshot_xmin(pg_current_snapshot())::text::bigint
THEN ROW(pg_postmaster_start_time(), p.tableoid, pg_relation_filenode(p.tableoid),
         p.ctid, p.xmin, pg_snapshot_xmax(pg_current_snapshot())::text::bigint >> 32,
         p.sha256)::text END
"""
