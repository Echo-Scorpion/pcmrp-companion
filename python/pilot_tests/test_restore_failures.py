"""Failed fresh restores retain their new instance and preserve the source."""

import pytest

from book_builder.pilot import backup_archive
from book_builder.pilot.backup_archive import restore_archive, verify_archive
from book_builder.pilot.policy import Actor, PolicyService
from pilot_tests.test_backup_archive import backup_tools, exported_archive  # noqa: F401


@pytest.mark.parametrize("fault", ["restore", "comparison"])
def test_failed_restore_retains_only_its_fresh_target(
    local_postgres,
    exported_archive,  # noqa: F811
    backup_tools,  # noqa: F811
    monkeypatch,
    fault,
):
    from uuid import uuid4

    source, directory, receipt = exported_archive
    archive = verify_archive(directory, receipt["manifestSha256"], source.instance_id, backup_tools)
    actor = Actor("S-1-5-21-1-2-3-1001", uuid4())
    before = PolicyService(source).read(actor)
    created = []
    original_create = backup_archive.create_synthetic_instance
    original_run = backup_archive.BackupTools.run

    def record_create(*args, **kwargs):
        __tracebackhide__ = True
        database = original_create(*args, **kwargs)
        created.append(database)
        return database

    def fail_restore(self, name, arguments, **kwargs):
        __tracebackhide__ = True
        if name == "pg_restore" and "--single-transaction" in arguments:
            raise ValueError("Injected restore failure")
        return original_run(self, name, arguments, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(backup_archive, "create_synthetic_instance", record_create)
        if fault == "restore":
            patch.setattr(backup_archive.BackupTools, "run", fail_restore)
        else:
            patch.setattr(backup_archive, "inventory", lambda _: {})
        with pytest.raises(ValueError, match="restore failure|differ"):
            restore_archive(
                archive,
                backup_tools,
                owner_conninfo=local_postgres.conninfo,
                bootstrap_token=local_postgres.bootstrap_token,
                administrator_sid=actor.sid,
            )
    assert len(created) == 1 and created[0].instance_id != source.instance_id
    with created[0].connect() as connection:
        assert (
            connection.execute("SELECT instance_id FROM pilot.instance").fetchone()["instance_id"]
            == created[0].instance_id
        )
        rows = connection.execute("SELECT count(*) AS n FROM pilot.state").fetchone()["n"]
        assert rows == (0 if fault == "restore" else 1)
        assert connection.execute("SELECT count(*) AS n FROM pilot.assertions").fetchone()["n"] == 0
    assert PolicyService(source).read(actor) == before
    assert (directory / "manifest.json").read_bytes() == archive.manifest
    assert (directory / "data.dump").read_bytes() == archive.content
