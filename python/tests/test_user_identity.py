"""T22: Test user identity stubs on LocalDB."""

import os
import tempfile

import pytest

from pcmrp.db import LocalDB


@pytest.fixture
def db():
    with tempfile.TemporaryDirectory() as tmp:
        db_path = os.path.join(tmp, "test.db")
        _db = LocalDB(db_path)
        yield _db
        _db.close()


class TestLocalDBUserStubs:
    def test_list_users_returns_empty(self, db):
        assert db.list_users() == []

    def test_add_user_raises(self, db):
        with pytest.raises(NotImplementedError, match="PostgreSQL"):
            db.add_user("Alice", initials="AL")
