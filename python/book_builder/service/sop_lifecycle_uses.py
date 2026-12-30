"""Keep retirement from stranding active work. Only return blocker names.

The caller holds the service state lock for a decision. Preview and decision
share these checks, including work outside the caller's dispatch scope. Do
not disclose the name of a restricted job, person, parent or customer here.
"""

ACTIVE_USES = """
WITH parent_heads AS (
    SELECT DISTINCT ON (p.procedure_id) p.procedure_id, p.revision
    FROM companion_service.lean_procedures p
    WHERE NOT EXISTS(SELECT 1 FROM companion_service.archived_procedures x
                     WHERE x.procedure_id=p.procedure_id)
    ORDER BY p.procedure_id,p.revision DESC
), parent_versions AS (
    SELECT * FROM parent_heads
    UNION
    SELECT s.procedure_id, max(s.revision) FROM companion_service.sop_read_subjects s
    JOIN parent_heads a USING(procedure_id) GROUP BY s.procedure_id
), live_cards AS (
    SELECT DISTINCT ON(card_id) card_id,retired,card
    FROM companion_service.lean_cards ORDER BY card_id,version DESC
), targets AS (
    SELECT DISTINCT ON(employee_id,skill_id) employee_id,target
    FROM companion_service.lean_training ORDER BY employee_id,skill_id,version DESC
), courses AS (
    SELECT DISTINCT ON(course_id) course_id,course
    FROM companion_service.skills_courses ORDER BY course_id,version DESC
), matrices AS (
    SELECT DISTINCT ON(matrix_id) definition
    FROM companion_service.skills_matrices ORDER BY matrix_id,version DESC
)
SELECT
    EXISTS(SELECT 1 FROM companion_service.lean_procedures
        WHERE procedure_id=%(key)s AND revision>%(revision)s) AS review,
    EXISTS(SELECT 1 FROM companion_service.sop_starts b
        WHERE b.procedure_id=%(key)s AND NOT EXISTS(
            SELECT 1 FROM companion_service.lean_records r
            WHERE r.details ? 'start_id' AND r.details->>'start_id'=b.start_id
        )) AS run,
    EXISTS(SELECT 1 FROM companion_service.lean_task_plans p
        JOIN companion_service.lean_task_dates d USING(task_id)
        LEFT JOIN LATERAL (
            SELECT action FROM companion_service.lean_task_events
            WHERE task_id=d.task_id AND due_on=d.due_on ORDER BY event DESC LIMIT 1
        ) e ON true WHERE p.procedure_id=%(key)s AND coalesce(e.action,'') NOT IN ('done','cancelled')
    ) AS task,
    EXISTS(SELECT 1 FROM parent_versions v JOIN companion_service.lean_procedures p USING(procedure_id,revision)
        WHERE p.content->'steps' @> jsonb_build_array(jsonb_build_object('link',
            jsonb_build_object('procedure_id',%(key)s::text)))
    ) AS parent,
    (EXISTS(SELECT 1 FROM live_cards WHERE NOT retired AND card->>'procedure_id'=%(key)s)
        OR EXISTS(SELECT 1 FROM companion_service.kanban_submissions s
            LEFT JOIN companion_service.kanban_decisions d USING(submission)
            WHERE d.submission IS NULL AND s.card->>'procedure_id'=%(key)s)
    ) AS card,
    EXISTS(SELECT 1 FROM companion_service.sop_copies c
        LEFT JOIN LATERAL (SELECT action FROM companion_service.sop_copy_events
            WHERE copy_id=c.copy_id ORDER BY version DESC LIMIT 1) e ON true
        WHERE c.procedure_id=%(key)s AND e.action IS DISTINCT FROM 'withdrawn'
    ) AS copy,
    EXISTS(SELECT 1 FROM (
        SELECT token,expires_at FROM companion_service.sop_posts WHERE target='SOP/'||%(key)s
        ORDER BY version DESC LIMIT 1
    ) l WHERE l.token IS NOT NULL AND l.expires_at>clock_timestamp()) AS post,
    EXISTS(SELECT 1 FROM targets t
        WHERE t.target->>'procedure_id'=%(key)s AND t.target->>'archived'='false'
    ) AS target,
    EXISTS(SELECT 1 FROM matrices m, jsonb_array_elements(m.definition->'skills') s
        WHERE m.definition->>'archived'='false' AND s->>'procedure_id'=%(key)s
    ) AS matrix,
    (EXISTS(SELECT 1 FROM courses c, jsonb_array_elements(c.course->'sections') s,
        jsonb_array_elements(s->'items') item
        WHERE c.course->>'archived'='false' AND item->>'procedure_id'=%(key)s)
    OR EXISTS(
        SELECT 1 FROM companion_service.skills_assignments a
        JOIN companion_service.skills_courses c ON c.course_id=a.course_id AND c.version=a.revision
        JOIN LATERAL (SELECT progress FROM companion_service.skills_events WHERE code=a.code
                       ORDER BY version DESC LIMIT 1) e ON true
        CROSS JOIN LATERAL jsonb_array_elements(c.course->'sections') s
        CROSS JOIN LATERAL jsonb_array_elements(s->'items') item
        CROSS JOIN LATERAL jsonb_array_elements(e.progress->'results') attempt
        WHERE item->>'procedure_id'=%(key)s AND item->>'skill_id'=attempt->>'skill_id'
          AND NOT coalesce((e.progress->>'cancelled')::boolean,false) AND attempt->>'state'<>'done'
    )) AS course
"""
