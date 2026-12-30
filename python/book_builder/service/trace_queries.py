"""Read one part across four ledgers in the caller's authorized, read-only snapshot."""

from psycopg.types.json import Jsonb

from .admission import CONTRACT
from .part_trace import EVENT_LIMIT, OperatorTraceResponse, timeline
from .store import Forbidden
from .users import authorize_permission


def read_trace(connection, actor, context, part_number):
    # Never read a restricted ledger and then filter the result in the browser.
    try:
        authorize_permission(connection, actor, "purchasing")
    except Forbidden:
        purchasing = False
    else:
        purchasing = True
    count = EVENT_LIMIT + 1
    part_match = Jsonb([{"part_number": part_number}])
    types = connection.execute(
        """SELECT a.at,a.after_revision AS revision,item->>'ticket_type' AS part_type
           FROM companion_service.policy_audit a
           CROSS JOIN LATERAL jsonb_array_elements(a.request->'parts') item
           WHERE a.operation='classify_parts' AND a.outcome='applied' AND (a.request->'parts') @> %s
             AND item->>'part_number'=%s AND item ? 'ticket_type'
           ORDER BY a.at DESC,a.after_revision DESC LIMIT %s""",
        (part_match, part_number, count),
    ).fetchall()
    # Engineering's read-only part_detail route, like policy, is available
    # to any authorized operator. Never include release material or names.
    ecns = connection.execute(
        """SELECT saved_at AS at,revision,action,status,details->'ecn'->>'proposal_id' AS proposal,
                  CASE WHEN action='part_ecn_resolve' THEN details->'ecn'->'corrections' END AS corrections,
                  CASE WHEN action IN ('part_ecn_return','part_ecn_decline') THEN details->>'reason'
                       ELSE details->'ecn'->>'reason' END AS reason
           FROM companion_service.bom_workspace_events
           WHERE parent_part_number=%s AND left(action,9)='part_ecn_'
           ORDER BY saved_at DESC,event_id DESC LIMIT %s""",
        (part_number, count),
    ).fetchall()
    orders = ()
    if purchasing:
        orders = connection.execute(
            """SELECT recorded_at AS at,order_id,revision,action,status,reason
               FROM companion_service.purchase_revisions
               WHERE (document->'lines') @> %s
               ORDER BY recorded_at DESC,order_id DESC,revision DESC LIMIT %s""",
            (part_match, count),
        ).fetchall()
    captures = connection.execute(
        """SELECT g.published_at AS at,g.cursor AS revision,g.captured_at,
                  COALESCE((SELECT jsonb_object_agg(o.field,jsonb_build_array(o.old_value,o.new_value))
                            FROM companion_service.source_observations o
                            WHERE o.generation_id=g.generation_id AND o.part_number=%s),'{}'::jsonb) AS observations
           FROM companion_service.source_generations g ORDER BY g.cursor DESC LIMIT %s""",
        (part_number, count),
    ).fetchall()
    events, more = timeline(types, ecns, orders, captures)
    return OperatorTraceResponse(
        contract=CONTRACT,
        context=context,
        part_number=part_number,
        events=events,
        has_more=more,
        purchasing=purchasing,
    )
