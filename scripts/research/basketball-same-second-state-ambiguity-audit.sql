-- Read-only audit: distinct score/clock states within provider-reported game-second groups.
-- Differing states are ambiguous at second precision, not necessarily erroneous source records.
-- Includes marker-pending rows as a separate lane; no live availability or model eligibility implied.
WITH a AS MATERIALIZED (
 SELECT json_extract(row_key,'$[0]') sport,json_extract(row_key,'$[1]') event_id,payload_json,'BASE_CERTIFIED' lane FROM ef_ref_record WHERE kind='game_action'
 UNION ALL
 SELECT d.sport,d.event_id,d.payload_json,CASE WHEN c.source_artifact IS NOT NULL THEN 'DELTA_CERTIFIED' ELSE 'MARKER_PENDING' END
 FROM ef_ref_basketball_delta d LEFT JOIN ef_ref_basketball_delta_import c ON c.snapshot_id=d.snapshot_id AND c.source_artifact=d.source_artifact WHERE d.kind='action'
), b AS (
 SELECT sport,event_id,lane,unixepoch(json_extract(payload_json,'$.wallClockAt')) t,
 COUNT(*) n,COUNT(DISTINCT json_array(json_extract(payload_json,'$.homeScore'),json_extract(payload_json,'$.awayScore'))) score_states,
 COUNT(DISTINCT json_array(json_extract(payload_json,'$.period'),json_extract(payload_json,'$.remainingSeconds'))) clock_states
 FROM a WHERE json_extract(payload_json,'$.wallClockKind')='PROVIDER_REPORTED_ACTION_TIME' AND unixepoch(json_extract(payload_json,'$.wallClockAt')) IS NOT NULL GROUP BY sport,event_id,lane,t
)
SELECT sport,lane,COUNT(*) AS timestamp_groups,SUM(n) AS action_rows,
 SUM(n>1) AS collision_groups,SUM(CASE WHEN n>1 THEN n ELSE 0 END) AS rows_in_collision_groups,
 SUM(score_states>1) AS conflicting_score_groups,SUM(clock_states>1) AS conflicting_clock_groups,
 SUM(score_states>1 OR clock_states>1) AS conflicting_state_groups,
 SUM(CASE WHEN score_states>1 OR clock_states>1 THEN n ELSE 0 END) AS rows_in_conflicting_state_groups
 FROM b GROUP BY sport,lane ORDER BY sport,lane;
