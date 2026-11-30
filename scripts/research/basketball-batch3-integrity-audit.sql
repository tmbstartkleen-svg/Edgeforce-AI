-- Basketball batch 3 staging integrity and certification readback.
-- Rows without a matching certificate remain unverified reference material.
WITH b AS MATERIALIZED (
 SELECT * FROM ef_ref_basketball_delta
 WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15370390008
), games AS (
 SELECT sport,event_id,payload_json FROM b WHERE kind='game'
), actions AS (
 SELECT sport,event_id,json_extract(payload_json,'$.playId') AS play_id,payload_json
 FROM b WHERE kind='action'
), players AS (
 SELECT sport,event_id,payload_json FROM b WHERE kind='player'
)
SELECT
 (SELECT COUNT(*) FROM b) AS staging_rows,
 (SELECT COUNT(*) FROM games) AS game_rows,
 (SELECT COUNT(*) FROM b x LEFT JOIN games g USING(sport,event_id) WHERE x.kind<>'game' AND g.event_id IS NULL) AS orphan_game_children,
 (SELECT COUNT(*) FROM b x LEFT JOIN actions a ON a.sport=x.sport AND a.event_id=x.event_id AND a.play_id=json_extract(x.payload_json,'$.playId') WHERE x.kind='action_player' AND a.play_id IS NULL) AS orphan_action_player_links,
 (SELECT COUNT(*) FROM players WHERE json_extract(payload_json,'$.status')='PLAYED' AND json_extract(payload_json,'$.pra') IS NOT (json_extract(payload_json,'$.points')+json_extract(payload_json,'$.rebounds')+json_extract(payload_json,'$.assists'))) AS incorrect_pra,
 (SELECT COUNT(*) FROM players WHERE json_extract(payload_json,'$.status')='DNP' AND (json_extract(payload_json,'$.minutesSeconds') IS NOT NULL OR json_extract(payload_json,'$.points') IS NOT NULL OR json_extract(payload_json,'$.rebounds') IS NOT NULL OR json_extract(payload_json,'$.assists') IS NOT NULL OR json_extract(payload_json,'$.pra') IS NOT NULL)) AS non_null_dnp_stats,
 (SELECT COUNT(*) FROM actions WHERE json_extract(payload_json,'$.playerStatDeltas') IS NOT NULL) AS unverified_player_stat_deltas,
 (SELECT COUNT(*) FROM players WHERE json_extract(payload_json,'$.calibrationEligible') IS NOT 0 OR json_extract(payload_json,'$.asOfFeaturesEligible') IS NOT 0 OR json_extract(payload_json,'$.executionEligible') IS NOT 0) AS player_eligibility_violations,
 (SELECT COUNT(*) FROM ef_ref_basketball_delta_import WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15370390008 AND calibration_eligible=0 AND execution_eligible=0) AS certificate_rows,
 (SELECT COALESCE(SUM(record_count),0) FROM ef_ref_basketball_delta_import WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15370390008 AND calibration_eligible=0 AND execution_eligible=0) AS certified_rows;
