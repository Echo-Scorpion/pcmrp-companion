"""Additive, explicitly installed Windows user permissions for schema-5 service databases.

The versioned SQL lives inside the signed worker. Earlier schema-5 workers can
still use their original rows. No runtime request or database startup installs
this extension, changes the initial Administrator, or rewrites business data.
"""

from hashlib import sha256
from uuid import UUID

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from book_builder.postgres_runtime import connection_options, local_target_matches, restricted_runtime

from .account_profile_schema import install_account_profile, verify_account_profile
from .agent_access_schema import create_agent_extension, install_agent_shop, verify_agent_extension
from .bom_access import create_bom_access, verify_bom_access
from .bom_schema import create_bom_extension, verify_bom_extension
from .bom_workflow_schema import create_workspace, verify_workspace
from .company_catalog_schema import install_company_catalog, verify_company_catalog
from .controlled_media_schema import install_media, verify_media
from .controlled_schema import create_controlled_extension, install_word_intake, verify_controlled_extension
from .database import EnrollmentMismatch, ServiceRuntimeDatabase, schema_digest
from .dispatch_schema import create_dispatch_extension, verify_dispatch_extension
from .employee_entry_schema import install_entry, verify_entry
from .identity_schema import approve_identity, install_identity, verify_identity
from .kanban_schema import install_kanban, verify_kanban
from .lean_schema import create_lean_extension, verify_lean_extension
from .lean_task_alert_schema import install_task_alerts, verify_task_alerts
from .lean_task_schema import create_task_extension, install_quick, verify_task_extension
from .lot_trace_schema import install_lot_trace, verify_lot_trace
from .managed_account_schema import create_managed_schema, verify_managed_schema
from .observed_lead_schema import create_observed_leads, verify_observed_leads
from .order_schema import create_orders_extension, verify_orders_extension
from .personal_language import install_language, verify_language
from .personal_schema import (
    create_personal_settings,
    has_personal_settings,
    install_suggestion_outcomes,
    verify_personal_settings,
)
from .picking_schema import create_picking_extension, verify_picking_extension
from .plan_review_schema import create_review_extension, verify_review_extension
from .private_mail_schema import install_private_mail, verify_private_mail
from .purchase_limit_schema import create_limit_extension, verify_limit_extension
from .purchase_preparation_schema import create_preparation_extension, verify_preparation_extension
from .purchase_schema import create_purchase_extension, verify_purchase_extension
from .quote_schema import create_quote_extension, index_quote_receipts, install_quote_review, verify_quote_extension
from .recount_schema import install_recounts, verify_recounts
from .sales_directory_schema import install_directory, verify_directory
from .sales_schema import create_sales_extension, verify_sales_extension
from .schedule_schema import create_schedule_extension, verify_schedule_extension
from .skills_board_schema import install_boards, verify_boards
from .skills_catalog_schema import install_catalog, verify_catalog
from .skills_evidence_schema import install_skills_evidence, verify_skills_evidence
from .skills_groups_schema import install_skills_groups, verify_skills_groups
from .skills_matrix_schema import install_skills_matrix, verify_skills_matrix
from .skills_personal_schema import install_personal_links, verify_personal_links
from .skills_schema import install_skills, verify_skills
from .skills_session_schema import install_skills_session_edits, verify_skills_session_edits
from .skills_station_schema import install_skills_station, verify_skills_station
from .sop_approval_schema import install_approval_pdfs, verify_approval_pdfs
from .sop_brand_schema import install_sop_brand, verify_sop_brand
from .sop_capture_schema import install_sop_capture, verify_sop_capture
from .sop_copy_schema import install_copies, verify_copies
from .sop_feedback_schema import install_sop_feedback, verify_sop_feedback
from .sop_handoff_schema import install_sop_handoff, verify_sop_handoff
from .sop_lifecycle_schema import install_lifecycle, verify_lifecycle
from .sop_order_schema import install_sop_order, verify_sop_order
from .sop_post_schema import install_posts, verify_posts
from .sop_schema import create_sop_extension, has_sop_extension, verify_sop_extension
from .sop_scope import install_sop_rules, verify_sop_rules
from .sop_site_schema import install_sop_sites, verify_sop_sites
from .suggestions_schema import SUGGESTIONS_SQL_SHA256, create_suggestions_extension, verify_suggestions_extension
from .systems_schema import create_systems_extension, verify_systems_extension
from .workflow_schema import create_workflow_extension, verify_workflow_extension

USER_SCHEMA_SQL = """
CREATE TABLE companion_service.users_schema (
    singleton boolean PRIMARY KEY CHECK (singleton),
    version integer NOT NULL CHECK (version = 1),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[a-f0-9]{64}$')
);
ALTER TABLE companion_service.principals
    ADD COLUMN account_name text CHECK (length(account_name) BETWEEN 1 AND 256),
    ADD COLUMN assign_part_types boolean NOT NULL DEFAULT false,
    ADD COLUMN manage_part_types boolean NOT NULL DEFAULT false,
    ADD COLUMN manage_users boolean NOT NULL DEFAULT false,
    ADD COLUMN access_revision bigint NOT NULL DEFAULT 1 CHECK (access_revision > 0);
ALTER TABLE companion_service.policy_audit DROP CONSTRAINT policy_audit_role_check;
ALTER TABLE companion_service.policy_audit ADD CONSTRAINT policy_audit_role_check CHECK (
    role = 'Administrator' OR (role = 'Operator' AND operation IN ('classify_parts','create_part_type','delete_part_type'))
);
CREATE TABLE companion_service.user_commands (
    actor_sid text NOT NULL, command_id uuid NOT NULL, assertion_id uuid NOT NULL,
    request jsonb NOT NULL, target_sid text, status text NOT NULL CHECK (
        status IN ('applied','stale_user','unknown_account','protected_user')),
    revision bigint CHECK (revision > 0), committed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (actor_sid,command_id)
);

-- Retain the original refusal of raw runtime INSERT/UPDATE/DELETE on the
-- identity registry. The only available write takes a named employee and can
-- never change a role, the administrator, or the caller's own enrollment.
CREATE FUNCTION companion_service.save_employee(
    manager text, employee text, expected bigint, account text, active boolean,
    may_assign boolean, may_catalog boolean, may_manage boolean
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE new_revision bigint;
BEGIN
    IF manager = employee OR NOT EXISTS (
        SELECT 1 FROM companion_service.principals
         WHERE sid=manager AND enabled AND (role='Administrator' OR manage_users)
    ) THEN
        RAISE insufficient_privilege USING MESSAGE='Employee access requires an authorized manager';
    END IF;
    IF expected IS NULL THEN
        INSERT INTO companion_service.principals (
            sid,role,account_name,enabled,assign_part_types,manage_part_types,manage_users
        ) VALUES (employee,'Operator',account,active,may_assign,may_catalog,may_manage)
        ON CONFLICT (sid) DO NOTHING RETURNING access_revision INTO new_revision;
    ELSE
        UPDATE companion_service.principals SET account_name=account,enabled=active,
            assign_part_types=may_assign,manage_part_types=may_catalog,manage_users=may_manage,
            access_revision=access_revision+1
        WHERE sid=employee AND role='Operator' AND access_revision=expected
        RETURNING access_revision INTO new_revision;
    END IF;
    RETURN new_revision;
END;
$$;
REVOKE ALL ON FUNCTION companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool) FROM PUBLIC;
"""
USER_SQL_SHA256 = sha256(USER_SCHEMA_SQL.encode("utf-8")).hexdigest()


def _create_user_registry(connection, runtime_role):
    connection.execute(USER_SCHEMA_SQL)
    connection.execute("INSERT INTO companion_service.users_schema VALUES (true,1,%s)", (USER_SQL_SHA256,))
    for grant in (
        "GRANT SELECT ON companion_service.users_schema,companion_service.user_commands TO {}",
        "GRANT INSERT ON companion_service.user_commands TO {}",
        "GRANT EXECUTE ON FUNCTION companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool) TO {}",
    ):
        connection.execute(sql.SQL(grant).format(sql.Identifier(runtime_role)))


def create_users_extension(connection, runtime_role):
    _create_user_registry(connection, runtime_role)
    create_systems_extension(connection, runtime_role)
    install_company_catalog(connection, runtime_role)
    create_controlled_extension(connection, runtime_role)
    install_media(connection, runtime_role)
    create_agent_extension(connection, runtime_role)
    create_suggestions_extension(connection, runtime_role)
    create_personal_settings(connection, runtime_role)
    create_workflow_extension(connection, runtime_role)
    create_quote_extension(connection, runtime_role)
    create_bom_extension(connection, runtime_role)
    create_bom_access(connection, runtime_role)
    create_workspace(connection, runtime_role)
    create_managed_schema(connection, runtime_role)
    create_purchase_extension(connection, runtime_role)
    create_limit_extension(connection, runtime_role)
    create_preparation_extension(connection, runtime_role)
    create_orders_extension(connection, runtime_role)
    create_review_extension(connection, runtime_role)
    install_recounts(connection, runtime_role)
    install_lot_trace(connection, runtime_role)
    create_dispatch_extension(connection, runtime_role)
    create_sales_extension(connection, runtime_role)
    install_directory(connection, runtime_role)
    create_lean_extension(connection, runtime_role)
    create_sop_extension(connection, runtime_role)
    install_sop_rules(connection, runtime_role)
    install_lifecycle(connection, runtime_role)
    install_approval_pdfs(connection, runtime_role)
    install_copies(connection, runtime_role)
    create_task_extension(connection, runtime_role)
    install_skills(connection, runtime_role)
    install_skills_groups(connection, runtime_role)
    install_skills_session_edits(connection, runtime_role)
    install_skills_matrix(connection, runtime_role)
    install_catalog(connection, runtime_role)
    install_skills_evidence(connection, runtime_role)
    install_skills_station(connection, runtime_role)
    install_personal_links(connection, runtime_role)
    install_sop_brand(connection, runtime_role)
    install_sop_order(connection, runtime_role)
    install_sop_capture(connection, runtime_role)
    install_sop_feedback(connection, runtime_role)
    install_posts(connection, runtime_role)
    install_boards(connection, runtime_role)
    install_task_alerts(connection, runtime_role)
    install_sop_handoff(connection, runtime_role)
    install_sop_sites(connection, runtime_role)
    install_language(connection, runtime_role)
    install_account_profile(connection, runtime_role)
    install_private_mail(connection, runtime_role)
    install_entry(connection, runtime_role)
    install_identity(connection, runtime_role)
    install_kanban(connection, runtime_role)
    create_picking_extension(connection, runtime_role)
    create_observed_leads(connection, runtime_role)
    create_schedule_extension(connection, runtime_role)


def verify_users_extension(connection):
    row = connection.execute("SELECT version,sql_sha256 FROM companion_service.users_schema WHERE singleton").fetchone()
    if not row or row["version"] != 1 or row["sql_sha256"] != USER_SQL_SHA256:
        raise EnrollmentMismatch("Windows user schema does not match its package")
    # Verify actual objects and runtime rights as well as their maintenance receipt.
    rights = connection.execute(
        "SELECT has_function_privilege('companion_service.save_employee(text,text,bigint,text,bool,bool,bool,bool)',"
        "'EXECUTE') AND has_table_privilege('companion_service.user_commands','INSERT') "
        "AND has_table_privilege('companion_service.user_commands','SELECT') "
        "AND NOT has_any_column_privilege('companion_service.principals','INSERT') "
        "AND NOT has_any_column_privilege('companion_service.principals','UPDATE') "
        "AND NOT has_table_privilege('companion_service.principals','DELETE') "
        "AND NOT has_table_privilege('companion_service.user_commands','DELETE') "
        "AND NOT has_table_privilege('companion_service.user_commands','UPDATE') AS valid"
    ).fetchone()
    if not rights["valid"]:
        raise EnrollmentMismatch("Windows user runtime permissions differ")
    verify_systems_extension(connection)
    verify_company_catalog(connection)
    verify_controlled_extension(connection)
    verify_media(connection)
    verify_agent_extension(connection)
    verify_suggestions_extension(connection)
    # A previous database remains usable until its owner installs the additive extension.
    if has_personal_settings(connection):
        verify_personal_settings(connection)
    verify_workflow_extension(connection)
    verify_quote_extension(connection)
    verify_bom_extension(connection)
    verify_bom_access(connection)
    verify_workspace(connection)
    verify_managed_schema(connection)
    verify_purchase_extension(connection)
    verify_limit_extension(connection)
    verify_preparation_extension(connection)
    verify_orders_extension(connection)
    verify_review_extension(connection)
    verify_dispatch_extension(connection)
    verify_sales_extension(connection)
    verify_directory(connection)
    verify_lean_extension(connection)
    verify_sop_extension(connection)
    verify_sop_rules(connection)
    verify_lifecycle(connection)
    verify_approval_pdfs(connection)
    verify_copies(connection)
    verify_task_extension(connection)
    verify_skills(connection)
    verify_skills_groups(connection)
    verify_skills_session_edits(connection)
    verify_skills_matrix(connection)
    verify_catalog(connection)
    verify_skills_evidence(connection)
    verify_skills_station(connection)
    verify_personal_links(connection)
    verify_sop_brand(connection)
    verify_sop_order(connection)
    verify_sop_capture(connection)
    verify_sop_feedback(connection)
    verify_posts(connection)
    verify_boards(connection)
    verify_task_alerts(connection)
    verify_sop_handoff(connection)
    verify_sop_sites(connection)
    verify_language(connection)
    verify_account_profile(connection)
    verify_private_mail(connection)
    verify_entry(connection)
    verify_identity(connection)
    verify_kanban(connection)
    verify_picking_extension(connection)
    verify_observed_leads(connection)
    verify_schedule_extension(connection)


def install_users_schema(
    owner_conninfo: str, *, bootstrap_token: UUID, runtime: ServiceRuntimeDatabase, company_identity=None
):
    from .enrollment import _private_cluster

    if (
        not isinstance(runtime, ServiceRuntimeDatabase)
        or not isinstance(bootstrap_token, UUID)
        or not bootstrap_token.int
        or not local_target_matches(owner_conninfo, database="postgres", user="pcmrp_service_bootstrap")
    ):
        raise EnrollmentMismatch("Expected enrolled service administrator credentials")
    runtime.connection_options()
    owner, service = (conninfo_to_dict(value) for value in (owner_conninfo, runtime.conninfo))
    if (
        set(owner) != set(service)
        or owner["port"] != service["port"]
        or not 32 <= len(owner["password"]) <= 256
        or owner["connect_timeout"] != "5"
    ):
        raise EnrollmentMismatch("Expected same-cluster private enrollment")
    target, runtime_role = service["dbname"], service["user"]
    owner_role = "service_owner_" + runtime.instance_id.hex
    with psycopg.connect(owner_conninfo, **(connection_options() | {"row_factory": None}), autocommit=True) as control:
        if not control.execute("SELECT pg_try_advisory_lock(177,0)").fetchone()[0]:
            raise EnrollmentMismatch("Another administrator owns service maintenance")
        _private_cluster(control, bootstrap_token)
        if control.execute(
            "SELECT pg_get_userbyid(datdba),datallowconn FROM pg_database WHERE datname=%s", (target,)
        ).fetchone() != (owner_role, True):
            raise EnrollmentMismatch("Unexpected service database ownership")
        with runtime.connect() as admitted:
            if not restricted_runtime(admitted):
                raise EnrollmentMismatch("Expected restricted runtime credentials")
        with psycopg.connect(make_conninfo(owner_conninfo, dbname=target), **connection_options()) as connection:
            connection.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(owner_role)))
            connection.execute("LOCK TABLE companion_service.state IN SHARE ROW EXCLUSIVE MODE")
            runtime.check_enrollment(connection, version=5, digest=schema_digest(5))
            exists = connection.execute("SELECT to_regclass('companion_service.users_schema') AS name").fetchone()[
                "name"
            ]
            if not exists:
                _create_user_registry(connection, runtime_role)
            systems = connection.execute("SELECT to_regclass('companion_service.systems_schema') AS name").fetchone()[
                "name"
            ]
            if not systems:
                create_systems_extension(connection, runtime_role)
            added_company_catalog = install_company_catalog(connection, runtime_role)
            controlled = connection.execute(
                "SELECT to_regclass('companion_service.controlled_schema') AS name"
            ).fetchone()["name"]
            if not controlled:
                create_controlled_extension(connection, runtime_role)
            added_word = install_word_intake(connection)
            added_media = install_media(connection, runtime_role)
            agents = connection.execute(
                "SELECT to_regclass('companion_service.agent_access_schema') AS name"
            ).fetchone()["name"]
            if not agents:
                create_agent_extension(connection, runtime_role)
            added_agent_tools = install_agent_shop(connection)
            suggestions = connection.execute(
                "SELECT to_regclass('companion_service.suggestions_schema') AS name"
            ).fetchone()["name"]
            if not suggestions:
                create_suggestions_extension(connection, runtime_role)
            personal = has_personal_settings(connection)
            if not personal:
                create_personal_settings(connection, runtime_role)
            added_outcomes = install_suggestion_outcomes(connection)
            workflows = connection.execute(
                "SELECT to_regclass('companion_service.part_type_workflow_schema') AS name"
            ).fetchone()["name"]
            if not workflows:
                create_workflow_extension(connection, runtime_role)
            quotes = connection.execute("SELECT to_regclass('companion_service.quote_schema') AS name").fetchone()[
                "name"
            ]
            if not quotes:
                create_quote_extension(connection, runtime_role)
            else:
                index_quote_receipts(connection)
                install_quote_review(connection, runtime_role)
            bom = connection.execute("SELECT to_regclass('companion_service.bom_schema') AS name").fetchone()["name"]
            if not bom:
                create_bom_extension(connection, runtime_role)
            bom_access = connection.execute(
                "SELECT to_regclass('companion_service.bom_access_schema') AS name"
            ).fetchone()["name"]
            if not bom_access:
                create_bom_access(connection, runtime_role)
            workspace = connection.execute(
                "SELECT to_regclass('companion_service.bom_workspace_schema') AS name"
            ).fetchone()["name"]
            if not workspace:
                create_workspace(connection, runtime_role)
            managed = connection.execute("SELECT to_regclass('companion_service.managed_schema') AS name").fetchone()[
                "name"
            ]
            if not managed:
                create_managed_schema(connection, runtime_role)
            purchases = connection.execute(
                "SELECT to_regclass('companion_service.purchase_schema') AS name"
            ).fetchone()["name"]
            if not purchases:
                create_purchase_extension(connection, runtime_role)
            limits = connection.execute(
                "SELECT to_regclass('companion_service.purchase_limit_schema') AS name"
            ).fetchone()["name"]
            if not limits:
                create_limit_extension(connection, runtime_role)
            preparation = connection.execute(
                "SELECT to_regclass('companion_service.purchase_preparation_schema') AS name"
            ).fetchone()["name"]
            if not preparation:
                create_preparation_extension(connection, runtime_role)
            orders = connection.execute("SELECT to_regclass('companion_service.order_schema') AS name").fetchone()[
                "name"
            ]
            if not orders:
                create_orders_extension(connection, runtime_role)
            reviews = connection.execute(
                "SELECT to_regclass('companion_service.plan_review_schema') AS name"
            ).fetchone()["name"]
            if not reviews:
                create_review_extension(connection, runtime_role)
            added_recounts = install_recounts(connection, runtime_role)
            added_trace = install_lot_trace(connection, runtime_role)
            dispatch = connection.execute("SELECT to_regclass('companion_service.dispatch_schema') AS name").fetchone()[
                "name"
            ]
            if not dispatch:
                create_dispatch_extension(connection, runtime_role)
            sales = connection.execute("SELECT to_regclass('companion_service.sales_schema') AS name").fetchone()[
                "name"
            ]
            if not sales:
                create_sales_extension(connection, runtime_role)
            added_directory = install_directory(connection, runtime_role)
            lean = connection.execute("SELECT to_regclass('companion_service.lean_schema') AS name").fetchone()["name"]
            if not lean:
                create_lean_extension(connection, runtime_role)
            sop = has_sop_extension(connection)
            if not sop:
                create_sop_extension(connection, runtime_role)
            added_sop_rules = install_sop_rules(connection, runtime_role)
            added_lifecycle = install_lifecycle(connection, runtime_role)
            added_approval_pdfs = install_approval_pdfs(connection, runtime_role)
            added_copies = install_copies(connection, runtime_role)
            tasks = connection.execute("SELECT to_regclass('companion_service.lean_task_schema') AS name").fetchone()[
                "name"
            ]
            if not tasks:
                create_task_extension(connection, runtime_role)
            added_quick = install_quick(connection, runtime_role)
            added_skills = install_skills(connection, runtime_role)
            added_groups = install_skills_groups(connection, runtime_role)
            added_session_edits = install_skills_session_edits(connection, runtime_role)
            added_matrices = install_skills_matrix(connection, runtime_role)
            added_catalog = install_catalog(connection, runtime_role)
            added_evidence = install_skills_evidence(connection, runtime_role)
            added_station = install_skills_station(connection, runtime_role)
            added_links = install_personal_links(connection, runtime_role)
            added_sop_brand = install_sop_brand(connection, runtime_role)
            added_sop_order = install_sop_order(connection, runtime_role)
            added_sop_capture = install_sop_capture(connection, runtime_role)
            added_feedback_policy = install_sop_feedback(connection, runtime_role)
            added_posts = install_posts(connection, runtime_role)
            added_boards = install_boards(connection, runtime_role)
            added_alerts = install_task_alerts(connection, runtime_role)
            added_handoffs = install_sop_handoff(connection, runtime_role)
            added_sites = install_sop_sites(connection, runtime_role)
            added_language = install_language(connection, runtime_role)
            added_profile = install_account_profile(connection, runtime_role)
            added_mail = install_private_mail(connection, runtime_role)
            added_entry = install_entry(connection, runtime_role)
            added_identity = install_identity(connection, runtime_role)
            identity_changed = approve_identity(connection, company_identity, runtime.instance_id)
            added_kanban = install_kanban(connection, runtime_role)
            picking = connection.execute("SELECT to_regclass('companion_service.picking_schema') AS name").fetchone()[
                "name"
            ]
            if not picking:
                create_picking_extension(connection, runtime_role)
            leads = connection.execute(
                "SELECT to_regclass('companion_service.observed_lead_schema') AS name"
            ).fetchone()["name"]
            if not leads:
                create_observed_leads(connection, runtime_role)
            schedule = connection.execute("SELECT to_regclass('companion_service.schedule_schema') AS name").fetchone()[
                "name"
            ]
            if not schedule:
                create_schedule_extension(connection, runtime_role)
            connection.execute(sql.SQL("SET LOCAL ROLE {}").format(sql.Identifier(runtime_role)))
            verify_users_extension(connection)
            verify_recounts(connection)
            verify_lot_trace(connection)
        with runtime.connect() as admitted:
            verify_users_extension(admitted)
            verify_recounts(admitted)
            verify_lot_trace(admitted)
    return {
        "schema": "companion-users-schema-2",
        "instance_id": str(runtime.instance_id),
        "sql_sha256": SUGGESTIONS_SQL_SHA256,
        "installed": not all(
            (
                exists,
                systems,
                not added_company_catalog,
                controlled,
                not added_word,
                not added_media,
                agents,
                not added_agent_tools,
                suggestions,
                personal,
                not added_outcomes,
                workflows,
                quotes,
                bom,
                bom_access,
                workspace,
                managed,
                purchases,
                limits,
                preparation,
                orders,
                reviews,
                not added_recounts,
                not added_trace,
                dispatch,
                sales,
                not added_directory,
                lean,
                sop,
                not added_sop_rules,
                not added_lifecycle,
                not added_approval_pdfs,
                not added_copies,
                tasks,
                not added_quick,
                not added_skills,
                not added_groups,
                not added_session_edits,
                not added_matrices,
                not added_catalog,
                not added_evidence,
                not added_station,
                not added_links,
                not added_sop_brand,
                not added_sop_order,
                not added_sop_capture,
                not added_feedback_policy,
                not added_posts,
                not added_boards,
                not added_alerts,
                not added_handoffs,
                not added_sites,
                not added_language,
                not added_profile,
                not added_mail,
                not added_entry,
                not added_identity,
                not identity_changed,
                not added_kanban,
                picking,
                leads,
                schedule,
            )
        ),
    }
