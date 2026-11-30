-- Eight fixed offsets, same cohort. Do not pool across offsets: windows can overlap between offsets.
-- Equal-game weighting and leave-one-game-out sensitivity, not confidence intervals or out-of-sample performance.
-- Select earliest observed start in first half of each fixed 240-second UTC bin.
-- Consecutive selected starts differ by >120s; contracts within an event-start are averaged, not independent.
-- Descriptive only; selected windows still cluster within seven games. No extrapolation, fills or ROI.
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
), unique_contract_windows AS (
 SELECT event_id,contract_id,start_t,MIN(start_p) start_p,MIN(end_p) end_p
 FROM windows WHERE end_p IS NOT NULL
 GROUP BY event_id,contract_id,start_t
 HAVING COUNT(DISTINCT start_p)=1 AND COUNT(DISTINCT end_p)=1
), event_windows AS (
 SELECT event_id,start_t,COUNT(*) contracts,AVG(ABS(end_p-start_p))*100 AS movement_pp
 FROM unique_contract_windows GROUP BY event_id,start_t
), offsets(offset_s) AS (VALUES(0),(30),(60),(90),(120),(150),(180),(210)), slots AS (
 SELECT o.offset_s,w.*,ROW_NUMBER() OVER (PARTITION BY o.offset_s,event_id,CAST((start_t-o.offset_s)/240 AS INTEGER) ORDER BY start_t) rn
 FROM event_windows w CROSS JOIN offsets o WHERE (start_t-o.offset_s)%240<120
), selected AS (
 SELECT *,LAG(start_t) OVER (PARTITION BY offset_s,event_id ORDER BY start_t) prev_t FROM slots WHERE rn=1
), pergame AS (
 SELECT offset_s,event_id,COUNT(*) n,AVG(movement_pp) mean_pp,SUM(CASE WHEN prev_t IS NOT NULL AND start_t-prev_t<=120 THEN 1 ELSE 0 END) overlap_violations
 FROM selected GROUP BY offset_s,event_id
), offset_stats AS (
 SELECT offset_s,COUNT(*) games,SUM(n) windows,ROUND(SUM(n*mean_pp)/SUM(n),3) window_weighted_pp,ROUND(AVG(mean_pp),3) equal_game_weighted_pp,ROUND(MIN(mean_pp),3) min_game_pp,ROUND(MAX(mean_pp),3) max_game_pp,SUM(overlap_violations) overlap_violations
 FROM pergame GROUP BY offset_s
), leave_one_out AS (
 SELECT a.offset_s,a.event_id excluded_event,AVG(b.mean_pp) mean_pp
 FROM pergame a JOIN pergame b ON a.offset_s=b.offset_s AND a.event_id<>b.event_id GROUP BY a.offset_s,a.event_id
)
SELECT a.*,ROUND(MIN(b.mean_pp),3) min_leave_one_game_out_pp,ROUND(MAX(b.mean_pp),3) max_leave_one_game_out_pp
FROM offset_stats a JOIN leave_one_out b ON a.offset_s=b.offset_s GROUP BY a.offset_s ORDER BY a.offset_s;
