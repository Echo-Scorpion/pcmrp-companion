"""Shared durable, loopback-only PostgreSQL configuration for new owned clusters."""

from pathlib import Path
from uuid import UUID

from .pilot.enrollment_files import ordinary, write_new


def write_configuration(database: Path, *, port: int, marker: str, token: UUID):
    """Write create-only configuration; caller claims and protects the new root."""
    ordinary(database)
    if (
        type(port) is not int
        or not 1024 <= port <= 65535
        or marker not in {"pcmrp.synthetic_bootstrap", "pcmrp.service_bootstrap"}
        or not isinstance(token, UUID)
        or not token.int
    ):
        raise ValueError("Invalid private cluster profile")

    def literal(path):
        return "'" + path.as_posix().replace("'", "''") + "'"

    configuration = [
        "listen_addresses = '127.0.0.1'",
        f"port = {port}",
        "ssl = off",
        "unix_socket_directories = ''",
        "password_encryption = 'scram-sha-256'",
        "fsync = on",
        "full_page_writes = on",
        "synchronous_commit = on",
        "max_connections = 20",
        "shared_buffers = '32MB'",
        "max_wal_senders = 0",
        "max_worker_processes = 0",
        "jit = off",
        "log_statement = 'none'",
        "log_min_error_statement = 'panic'",
        "log_parameter_max_length = 0",
        "log_parameter_max_length_on_error = 0",
        "logging_collector = on",
        "log_destination = 'stderr'",
        "log_filename = 'postgresql-%a.log'",
        "log_rotation_age = '1d'",
        "log_truncate_on_rotation = on",
        f"data_directory = {literal(database / 'data')}",
        f"hba_file = {literal(database / 'pg_hba.conf')}",
        f"ident_file = {literal(database / 'pg_ident.conf')}",
        f"log_directory = {literal(database / 'logs')}",
        f"{marker} = '{token}'",
    ]
    (database / "logs").mkdir()
    write_new(database / "postgresql.conf", ("\n".join(configuration) + "\n").encode("utf-8"))
    write_new(
        database / "pg_hba.conf",
        b"host all all 127.0.0.1/32 scram-sha-256\nhost all all 0.0.0.0/0 reject\nhost all all ::/0 reject\n",
    )
    write_new(database / "pg_ident.conf", b"# No identity maps for this private cluster.\n")
