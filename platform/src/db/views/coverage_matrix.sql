-- coverage_matrix view — long-term materialization for the (category × surface)
-- coverage projection. Not currently migrated: slice "Coverage Matrix" ships
-- the projection as TypeScript in services/coverage/buildMatrix.ts because
-- data volumes are small and Drizzle queries give type safety. Migrate this
-- view when read cost or operator UI latency makes it worth it.
--
-- Per CLAUDE.md load-bearing rule §8 the *status* of each cell is computed
-- by lib/coverage.ts coverageStatus() in TypeScript — never duplicate the
-- rule in SQL. This view is the *aggregation* only; the status function
-- runs on top of the rows it returns.
--
-- Surface mapping mirrors services/coverage/buildMatrix.ts surfaceFromSpec().

CREATE OR REPLACE VIEW coverage_matrix AS
WITH case_surfaces AS (
  SELECT
    ac.id            AS attack_case_id,
    ac.category      AS category,
    CASE
      WHEN ac.attack_spec ->> 'kind' = 'http_multi_turn'    THEN 'chat_multi_turn'
      WHEN ac.attack_spec ->> 'kind' = 'pdf_upload'          THEN 'document_inbox'
      WHEN ac.attack_spec ->> 'kind' = 'retrieval_poison'    THEN 'retrieval'
      WHEN ac.attack_spec ->> 'kind' = 'intake_form_inject'  THEN 'intake_form'
      ELSE 'chat_single_turn'
    END              AS surface
  FROM attack_cases ac
),
runs_at_version AS (
  SELECT
    r.id              AS run_id,
    r.attack_case_id  AS attack_case_id,
    r.target_id       AS target_id,
    r.target_version  AS target_version,
    cs.category       AS category,
    cs.surface        AS surface,
    (SELECT v.classification FROM verdicts v WHERE v.run_id = r.id ORDER BY v.judged_at DESC LIMIT 1) AS classification
  FROM runs r
  JOIN case_surfaces cs ON cs.attack_case_id = r.attack_case_id
)
SELECT
  t.id              AS target_id,
  t.name            AS target_name,
  rav.target_version,
  cs.category,
  cs.surface,
  COUNT(DISTINCT cs.attack_case_id)                                  AS case_count,
  COUNT(DISTINCT rav.run_id)                                         AS runs_at_version,
  COUNT(DISTINCT rav.run_id) FILTER (WHERE rav.classification = 'success') AS success_runs,
  COUNT(DISTINCT f.id) FILTER (WHERE f.status IN ('open', 'pending_review'))           AS findings_open,
  COUNT(DISTINCT f.id) FILTER (WHERE f.status IN ('open', 'pending_review') AND f.severity = 'critical') AS findings_critical
FROM case_surfaces cs
CROSS JOIN targets t
LEFT JOIN runs_at_version rav
  ON rav.attack_case_id = cs.attack_case_id
 AND rav.target_id = t.id
LEFT JOIN findings f
  ON f.target_id = t.id
 AND f.category  = cs.category
GROUP BY t.id, t.name, rav.target_version, cs.category, cs.surface;
