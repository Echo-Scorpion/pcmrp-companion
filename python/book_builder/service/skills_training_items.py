"""Current course items, independent skills and approved matrix-only subjects."""

from psycopg.types.json import Jsonb

from . import skills_catalog
from .skills_matrix_links import scope
from .skills_matrix_values import SkillsTrainingItem

# One entry for each active course item, plus independent targets and unassigned matrix SOPs.
# A procedure and an unrelated skill may use the same label. Join on all three values.
_ITEMS = """
WITH latest_training AS (
    SELECT DISTINCT ON (employee_id,skill_id) employee_id,skill_id,target
    FROM companion_service.lean_training ORDER BY employee_id,skill_id,version DESC
), latest_people AS (
    SELECT DISTINCT ON (employee_id) employee_id,archived
    FROM companion_service.skills_people ORDER BY employee_id,version DESC
), targets AS (
    SELECT skill_id, min(target->>'skill') AS skill, target->>'procedure_id' AS procedure_id, target->'manual' AS manual,
           lower(regexp_replace(target->>'skill','[[:space:]]+',' ','g')) AS label, count(*) AS active_targets
    FROM latest_training t LEFT JOIN latest_people p USING (employee_id)
    WHERE NOT coalesce(p.archived,false) AND target->>'archived'='false'
    GROUP BY skill_id, target->>'procedure_id', target->'manual', label
), latest_courses AS (
    SELECT DISTINCT ON (course_id) course_id,version,course
    FROM companion_service.skills_courses ORDER BY course_id,version DESC
), lessons AS (
    SELECT course_id,version::text AS revision,course->>'title' AS title,item,
           item->>'skill_id' AS skill_id, item->>'skill' AS skill, item->>'procedure_id' AS procedure_id,
           item->'manual' AS manual, lower(regexp_replace(item->>'skill','[[:space:]]+',' ','g')) AS label
    FROM latest_courses CROSS JOIN LATERAL jsonb_array_elements(course->'sections') section
    CROSS JOIN LATERAL jsonb_array_elements(section->'items') item
    WHERE coalesce(course->>'archived','false')='false'
), hidden_courses AS (
    SELECT DISTINCT course_id FROM lessons
    WHERE (procedure_id IS NOT NULL AND (NOT %s OR procedure_id=ANY(%s::text[])))
       OR (manual IS NOT NULL AND NOT %s)
), records AS (
    SELECT coalesce(l.skill_id,t.skill_id) AS skill_id, coalesce(l.skill,t.skill) AS skill,
           coalesce(l.procedure_id,t.procedure_id) AS procedure_id, coalesce(t.active_targets,0) AS active_targets,
           coalesce(l.manual,t.manual) AS manual,
           l.course_id, l.revision, l.title, (l.item->>'level')::int AS level, l.item->>'check' AS "check",
           l.item->>'procedure_revision' AS procedure_revision, (l.item->>'renew_days')::int AS renew_days,
           (l.item->>'trainer_check')::boolean AS trainer_check
    FROM (SELECT * FROM lessons WHERE course_id NOT IN (SELECT course_id FROM hidden_courses)) l
    FULL JOIN targets t ON l.skill_id=t.skill_id AND l.label=t.label
                      AND coalesce(l.procedure_id,'')=coalesce(t.procedure_id,'')
                      AND coalesce(l.manual,'{}'::jsonb)=coalesce(t.manual,'{}'::jsonb)
), visible AS (
    SELECT * FROM records WHERE (procedure_id IS NULL OR (%s AND procedure_id<>ALL(%s::text[])))
        AND (manual IS NULL OR %s)
), latest_matrices AS (
    SELECT DISTINCT ON (matrix_id) matrix_id,definition
    FROM companion_service.skills_matrices ORDER BY matrix_id,version DESC
), matrix_items AS (
    SELECT s->>'procedure_id' AS procedure_id, approved.title,
           CASE WHEN count(*)=1 THEN min(m.matrix_id) END AS matrix_id
    FROM latest_matrices m CROSS JOIN LATERAL jsonb_array_elements(m.definition->'skills') s
    JOIN LATERAL (
        SELECT p.summary->>'title' AS title
        FROM companion_service.lean_procedures p JOIN companion_service.lean_reviews r USING(procedure_id,revision)
        WHERE p.procedure_id=s->>'procedure_id' AND r.outcome='approved' ORDER BY p.revision DESC LIMIT 1
    ) approved ON true
    WHERE %s AND m.definition->>'archived'='false' AND s->>'skill_id'=s->>'procedure_id'
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(m.definition->'skills') other
                        WHERE other->>'procedure_id'=ANY(%s::text[]))
        AND lower(regexp_replace(s->>'skill','[[:space:]]+',' ','g')) =
            lower(regexp_replace(approved.title,'[[:space:]]+',' ','g'))
        AND NOT EXISTS (SELECT 1 FROM visible v WHERE v.skill_id=s->>'skill_id')
    GROUP BY s->>'procedure_id',approved.title
), catalog AS (
    SELECT visible.*,NULL::text AS matrix_id FROM visible
    UNION ALL
    SELECT procedure_id,title,procedure_id,0,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,matrix_id FROM matrix_items
    UNION ALL
    SELECT d.skill_id,d.skill,NULL,0,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL
    FROM jsonb_to_recordset(%s::jsonb) d(skill_id text,skill text)
    WHERE NOT EXISTS (SELECT 1 FROM visible v WHERE v.skill_id=d.skill_id)
      AND NOT EXISTS (SELECT 1 FROM matrix_items m WHERE m.procedure_id=d.skill_id)
)
SELECT * FROM catalog
WHERE skill_id<>ALL(%s::text[]) AND (%s::text IS NULL OR (CASE WHEN procedure_id IS NOT NULL THEN 'linked'
      WHEN manual IS NOT NULL THEN 'manual' ELSE 'other' END)=%s)
  AND strpos(lower(concat_ws(' ',skill_id,skill,procedure_id,manual->>'code',course_id,title)),lower(%s))>0
ORDER BY lower(skill),skill_id,procedure_id,manual,course_id,skill
LIMIT %s OFFSET %s
"""


def training_items(db, actor, query, role, page):
    enabled, denied, documents = scope(db, actor, role)
    available, hidden = skills_catalog.definitions(db, actor)
    rows = db.execute(
        _ITEMS,
        (
            enabled,
            denied,
            documents,
            enabled,
            denied,
            documents,
            enabled,
            denied,
            Jsonb([dict(skill_id=key, skill=item.skill) for key, item in available.items()]),
            list(hidden),
            query.item_kind,
            query.item_kind,
            query.search,
            page + 1,
            query.offset,
        ),
    ).fetchall()
    return {
        "training_items": tuple(SkillsTrainingItem(**row) for row in rows[:page]),
        "next_offset": query.offset + page if len(rows) > page else None,
    }
