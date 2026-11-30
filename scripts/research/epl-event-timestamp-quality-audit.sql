-- EPL key-event timestamp alignment quality, not a trading backtest.
-- One row per observed soccer key event in the five captured matches.
-- Strictly earlier provider sample; no forward fill from a future observation.
-- Lag thresholds are diagnostic only, not entry or exit rules.
WITH prices AS MATERIALIZED (
 SELECT event_id,json_extract(payload_json,'$.outcomeId') AS role,
 json_extract(payload_json,'$.observedAtUnix') AS t
 FROM ef_ref_epl_price_delta
 WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15368463461 AND kind='price'
), events AS MATERIALIZED (
 SELECT event_id,play_id,unixepoch(json_extract(payload_json,'$.wallClockAt')) AS event_t,
 json_extract(payload_json,'$.scoringPlay') AS goal
 FROM ef_ref_epl_key_event
 WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15369171245
 AND event_id IN (SELECT DISTINCT event_id FROM prices)
), roles(role) AS (VALUES('HOME'),('DRAW'),('AWAY')),
 nearest AS (
 SELECT e.event_id,e.play_id,e.goal,e.event_t,r.role,MAX(p.t) AS nearest_t
 FROM events e CROSS JOIN roles r LEFT JOIN prices p
 ON p.event_id=e.event_id AND p.role=r.role AND p.t<e.event_t AND p.t>=e.event_t-60
 GROUP BY e.event_id,e.play_id,e.goal,e.event_t,r.role
), event_quality AS (
 SELECT event_id,play_id,goal,COUNT(nearest_t) AS matched_roles,
 MAX(event_t-nearest_t) AS max_lag,MIN(event_t-nearest_t) AS min_lag,
 MAX(nearest_t)-MIN(nearest_t) AS cross_role_skew
 FROM nearest GROUP BY event_id,play_id,goal
), scopes AS (
 SELECT 'ALL' AS scope,* FROM event_quality
 UNION ALL SELECT 'GOALS',* FROM event_quality WHERE goal=1
 UNION ALL SELECT event_id,* FROM event_quality
)
SELECT scope,COUNT(*) AS events,SUM(matched_roles) AS matched_roles,
 SUM(matched_roles=3 AND max_lag<=15) AS all_roles_within_15s,
 SUM(matched_roles=3 AND max_lag<=30) AS all_roles_within_30s,
 SUM(matched_roles=3 AND max_lag<=60) AS all_roles_within_60s,
 SUM(matched_roles=3 AND cross_role_skew=0) AS all_roles_same_timestamp,
 SUM(matched_roles<3) AS incomplete_events,
 ROUND(AVG(CASE WHEN matched_roles=3 THEN cross_role_skew END),2) AS mean_complete_skew_seconds,
 MAX(CASE WHEN matched_roles=3 THEN cross_role_skew END) AS max_complete_skew_seconds
 FROM scopes GROUP BY scope ORDER BY scope;
