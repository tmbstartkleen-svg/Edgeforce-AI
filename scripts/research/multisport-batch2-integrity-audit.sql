-- Multisport batch 2 staging integrity audit (reference-only).
-- Counts are stat-line records, not independent athlete-games or training examples.
WITH s AS MATERIALIZED (
 SELECT * FROM ef_ref_multisport_batch2_stat WHERE snapshot_id='2026-11-30-15362221701'
), g AS MATERIALIZED (
 SELECT * FROM ef_ref_multisport_batch2_game WHERE snapshot_id='2026-11-30-15362221701'
), f AS MATERIALIZED (
 SELECT row_key FROM ef_ref_record WHERE snapshot_id='2026-11-30-15362221701' AND kind='fixture'
 UNION ALL
 SELECT d.row_key FROM ef_ref_fixture_delta d
 JOIN ef_ref_fixture_delta_import c ON c.snapshot_id=d.snapshot_id AND c.source_artifact=d.source_artifact
 WHERE d.snapshot_id='2026-11-30-15362221701' AND d.kind='fixture'
 AND c.calibration_eligible=0 AND c.execution_eligible=0
), sc AS (
 SELECT sport,event_id,COUNT(*) AS n FROM s GROUP BY sport,event_id
)
SELECT (SELECT COUNT(*) FROM g) AS games,
 (SELECT COUNT(*) FROM s) AS stat_lines,
 (SELECT COUNT(*) FROM g JOIN ef_ref_multisport_game old USING(snapshot_id,sport,event_id)) AS prior_game_overlap,
 (SELECT COUNT(*) FROM g WHERE (SELECT COUNT(*) FROM f WHERE f.row_key=g.fixture_key)<>1) AS missing_or_ambiguous_fixture,
 (SELECT COUNT(*) FROM s LEFT JOIN g USING(snapshot_id,sport,event_id) WHERE g.event_id IS NULL) AS orphan_stat_lines,
 (SELECT COUNT(*) FROM g LEFT JOIN sc USING(sport,event_id) WHERE g.stat_lines IS NOT sc.n) AS game_count_mismatches,
 (SELECT COUNT(*) FROM s WHERE json_extract(payload_json,'$.classification') IS NOT 'RETROSPECTIVE_PROVIDER_STAT_LINE' OR json_extract(payload_json,'$.calibrationEligible') IS NOT 0 OR json_extract(payload_json,'$.executionEligible') IS NOT 0 OR json_extract(payload_json,'$.asOfFeaturesEligible') IS NOT 0 OR json_extract(payload_json,'$.completeStatsVerified') IS NOT 0 OR json_extract(payload_json,'$.statTotalsReconciled') IS NOT 0) AS eligibility_violations,
 (SELECT COUNT(*) FROM s WHERE json_extract(payload_json,'$.status')='DNP' AND EXISTS (SELECT 1 FROM json_each(s.payload_json,'$.values') WHERE type<>'null')) AS invalid_dnp_lines,
 (SELECT stat_lines FROM ef_ref_multisport_batch2_import WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15370866247 AND calibration_eligible=0 AND execution_eligible=0) AS certified_stat_lines;
