"""Explicit test-operator confirmation through the public Documents interface."""

from uuid import uuid4


def render_reviewed_book(documents, params):
    prepared = documents.prepare_production_book(params, uuid4().hex)
    return documents.render_prepared_book(
        prepared["resource"],
        {
            **params,
            "preparation_id": prepared["view"]["preparation_id"],
            "accepted_warning_ids": prepared["view"]["warning_ids"],
        },
    )
