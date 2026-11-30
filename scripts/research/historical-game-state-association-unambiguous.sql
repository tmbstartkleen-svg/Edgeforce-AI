-- Exclude provider seconds containing incompatible game states or missing state fields.
-- Retrospective event-state / price association, not a causal or trading backtest.
-- Post-action score and period are descriptive labels, not pre-action features.
-- Start price strictly before provider action timestamp, end exactly 120s after start.
-- A matched action-contract pair is the grain; repeated/shared price windows are not independent.
WITH action_clock_rows AS MATERIALIZED (
 SELECT json_extract(payload_json,'$.eventId') event_id,payload_json FROM ef_ref_record
 WHERE snapshot_id='2026-11-30-15362221701' AND kind='game_action' AND json_extract(row_key,'$[0]')='nba'
 UNION ALL
 SELECT event_id,payload_json FROM ef_ref_basketball_delta
 WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15366695144 AND kind='action' AND sport='nba'
), clock_groups AS MATERIALIZED (
 SELECT event_id,unixepoch(json_extract(payload_json,'$.wallClockAt')) AS t,
 COUNT(DISTINCT json_array(json_extract(payload_json,'$.homeScore'),json_extract(payload_json,'$.awayScore'),json_extract(payload_json,'$.period'),json_extract(payload_json,'$.remainingSeconds'))) AS states,
 SUM(CASE WHEN json_type(payload_json,'$.homeScore')='integer' AND json_type(payload_json,'$.awayScore')='integer' AND json_type(payload_json,'$.period')='integer' AND json_type(payload_json,'$.remainingSeconds') IN ('integer','real') THEN 0 ELSE 1 END) AS invalid_states
 FROM action_clock_rows WHERE json_extract(payload_json,'$.wallClockKind')='PROVIDER_REPORTED_ACTION_TIME' AND unixepoch(json_extract(payload_json,'$.wallClockAt')) IS NOT NULL GROUP BY event_id,t
), pairs AS MATERIALIZED (
 SELECT p.payload_json AS pair_json,a.payload_json AS action_json
 FROM ef_ref_record p JOIN ef_ref_record a
 ON a.snapshot_id=p.snapshot_id AND a.kind='game_action'
 AND a.row_key=json_array('nba',json_extract(p.payload_json,'$.eventId'),json_extract(p.payload_json,'$.playId'))
 WHERE p.snapshot_id='2026-11-30-15362221701' AND p.kind='action_price_reference'
 UNION ALL
 SELECT p.payload_json,a.payload_json
 FROM ef_ref_market_delta p JOIN ef_ref_basketball_delta a
 ON a.snapshot_id=p.snapshot_id AND a.source_artifact=15366695144
 AND a.sport='nba' AND a.event_id=p.event_id AND a.kind='action'
 AND a.row_key=json_array(json_extract(p.payload_json,'$.playId'))
 WHERE p.snapshot_id='2026-11-30-15362221701' AND p.source_artifact=15366821977 AND p.kind='pair'
), prices AS MATERIALIZED (
 SELECT json_extract(payload_json,'$.eventId') AS event_id,json_extract(payload_json,'$.contractId') AS contract_id,
 json_extract(payload_json,'$.observedAtUnix') AS t,json_extract(payload_json,'$.price') AS p
 FROM ef_ref_record WHERE snapshot_id='2026-11-30-15362221701' AND kind='market_price'
 UNION ALL
 SELECT event_id,json_extract(payload_json,'$.contractId'),json_extract(payload_json,'$.observedAtUnix'),json_extract(payload_json,'$.price')
 FROM ef_ref_market_delta WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15366821977 AND kind='price'
), aligned AS MATERIALIZED (
 SELECT json_extract(pair_json,'$.eventId') AS event_id,json_extract(pair_json,'$.playId') AS play_id,
 json_extract(pair_json,'$.contractId') AS contract_id,json_extract(pair_json,'$.marketObservedAtUnix') AS start_t,
 json_extract(pair_json,'$.price') AS start_p,json_extract(action_json,'$.period') AS period,
 abs(json_extract(action_json,'$.homeScore')-json_extract(action_json,'$.awayScore')) AS margin,
 CASE WHEN json_extract(action_json,'$.scoreCorrection')=1 THEN 'score correction'
 WHEN json_extract(action_json,'$.scoreValue')>0 THEN 'scoring action'
 ELSE 'other action' END AS action_type
 FROM pairs JOIN clock_groups g ON g.event_id=json_extract(pair_json,'$.eventId') AND g.t=unixepoch(json_extract(action_json,'$.wallClockAt'))
 WHERE g.states=1 AND g.invalid_states=0
 AND json_extract(action_json,'$.wallClockKind')='PROVIDER_REPORTED_ACTION_TIME'
 AND json_extract(pair_json,'$.lagSeconds') BETWEEN 1 AND 60
 AND json_extract(pair_json,'$.actionWallClockAt')=json_extract(action_json,'$.wallClockAt')
), windows AS MATERIALIZED (
 SELECT a.*, b.p AS end_p FROM aligned a LEFT JOIN prices b
 ON a.event_id=b.event_id AND a.contract_id=b.contract_id AND b.t=a.start_t+120
), groups AS (
 SELECT 'quarter' AS dimension,CASE WHEN period>4 THEN 'OT' ELSE 'Q'||period END AS segment,* FROM windows
 UNION ALL SELECT 'absolute score margin',CASE WHEN margin=0 THEN 'Tied' WHEN margin<=5 THEN '1-5' WHEN margin<=10 THEN '6-10' WHEN margin<=20 THEN '11-20' ELSE '21+' END,* FROM windows
 UNION ALL SELECT 'action type',action_type,* FROM windows
)
SELECT dimension,segment,COUNT(*) AS action_contract_pairs,COUNT(end_p) AS matched_endpoints,
 COUNT(DISTINCT CASE WHEN end_p IS NOT NULL THEN json_array(event_id,contract_id,start_t) END) AS distinct_price_windows,
 COUNT(DISTINCT event_id) AS games,
 ROUND(AVG(ABS(end_p-start_p))*100,3) AS mean_absolute_change_pp
 FROM groups GROUP BY dimension,segment ORDER BY dimension,segment;
