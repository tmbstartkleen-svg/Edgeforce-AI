-- Read-only staging audit. Counts distinct game-second observations, not independent forecasts.
-- Pair presence is a historical reference, not an executable quote or proof of a fill.
-- Includes marker-pending basketball records separately.
WITH a AS MATERIALIZED (
 SELECT json_extract(row_key,'$[0]') sport,json_extract(row_key,'$[1]') event_id,payload_json, 'BASE_CERTIFIED' lane FROM ef_ref_record WHERE kind='game_action'
 UNION ALL
 SELECT d.sport,d.event_id,d.payload_json,CASE WHEN c.source_artifact IS NOT NULL THEN 'DELTA_CERTIFIED' ELSE 'MARKER_PENDING' END lane
 FROM ef_ref_basketball_delta d LEFT JOIN ef_ref_basketball_delta_import c ON c.snapshot_id=d.snapshot_id AND c.source_artifact=d.source_artifact
 WHERE d.kind='action'
), p AS MATERIALIZED (
 SELECT json_extract(row_key,'$[1]') event_id,json_extract(payload_json,'$.playId') play_id FROM ef_ref_record WHERE kind='action_price_reference'
 UNION
 SELECT event_id,json_extract(payload_json,'$.playId') play_id FROM ef_ref_market_delta WHERE kind='pair'
), pergame AS (
 SELECT a.sport,a.lane,a.event_id,COUNT(*) n,
 SUM(CASE WHEN json_extract(a.payload_json,'$.wallClockKind')='PROVIDER_REPORTED_ACTION_TIME' AND unixepoch(json_extract(a.payload_json,'$.wallClockAt')) IS NOT NULL THEN 1 ELSE 0 END) timed,
 COUNT(DISTINCT CASE WHEN json_extract(a.payload_json,'$.wallClockKind')='PROVIDER_REPORTED_ACTION_TIME' THEN unixepoch(json_extract(a.payload_json,'$.wallClockAt')) END) distinct_seconds,
 SUM(CASE WHEN p.play_id IS NOT NULL THEN 1 ELSE 0 END) paired
 FROM a LEFT JOIN p ON p.event_id=a.event_id AND p.play_id=json_extract(a.payload_json,'$.playId')
 GROUP BY a.sport,a.lane,a.event_id
)
SELECT sport,lane,COUNT(*) games,SUM(n) action_rows,SUM(timed) explicit_time_rows,SUM(distinct_seconds) distinct_event_seconds,SUM(timed-distinct_seconds) extra_same_second_rows,SUM(paired) actions_with_price_reference,SUM(CASE WHEN paired>0 THEN 1 ELSE 0 END) games_with_price_reference
FROM pergame GROUP BY sport,lane ORDER BY sport,lane;
