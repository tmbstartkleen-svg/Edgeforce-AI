-- Paired retrospective 60/120/300-second movement on identical contract starts and game windows.
-- Require exact prices at all four timestamps; no forward filling. First half of fixed 600-second bins.
-- Never choose a sampling offset using observed returns. No trading performance or calibration inference.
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
), starts AS MATERIALIZED (
 SELECT event_id,contract_id,start_t,MIN(start_p) AS start_p
 FROM aligned GROUP BY event_id,contract_id,start_t
 HAVING COUNT(DISTINCT start_p)=1 AND MIN(start_p) BETWEEN 0 AND 1
), unique_prices AS MATERIALIZED (
 SELECT event_id,contract_id,t,MIN(p) AS p FROM prices GROUP BY event_id,contract_id,t
 HAVING COUNT(DISTINCT p)=1 AND COUNT(p)=COUNT(*) AND MIN(p) BETWEEN 0 AND 1
), matched AS MATERIALIZED (
 SELECT s.*,a.p AS p60,b.p AS p120,c.p AS p300
 FROM starts s JOIN unique_prices z ON z.event_id=s.event_id AND z.contract_id=s.contract_id AND z.t=s.start_t AND z.p=s.start_p
 JOIN unique_prices a ON a.event_id=s.event_id AND a.contract_id=s.contract_id AND a.t=s.start_t+60
 JOIN unique_prices b ON b.event_id=s.event_id AND b.contract_id=s.contract_id AND b.t=s.start_t+120
 JOIN unique_prices c ON c.event_id=s.event_id AND c.contract_id=s.contract_id AND c.t=s.start_t+300
), event_windows AS (
 SELECT event_id,start_t,COUNT(*) contracts,AVG(ABS(p60-start_p))*100 AS m60,AVG(ABS(p120-start_p))*100 AS m120,AVG(ABS(p300-start_p))*100 AS m300
 FROM matched GROUP BY event_id,start_t
), slots AS (
 SELECT *,ROW_NUMBER() OVER (PARTITION BY event_id,CAST(start_t/600 AS INTEGER) ORDER BY start_t) rn
 FROM event_windows WHERE start_t%600<300
), selected AS (
 SELECT *,LAG(start_t) OVER (PARTITION BY event_id ORDER BY start_t) prev_t FROM slots WHERE rn=1
), pergame AS (
 SELECT event_id,COUNT(*) n,SUM(contracts) contracts,AVG(m60) m60,AVG(m120) m120,AVG(m300) m300,SUM(CASE WHEN prev_t IS NOT NULL AND start_t-prev_t<=300 THEN 1 ELSE 0 END) overlap_violations
 FROM selected GROUP BY event_id
)
SELECT 'ALL' event_id,COUNT(*) games,SUM(n) windows,SUM(contracts) contract_windows,ROUND(SUM(n*m60)/SUM(n),3) mean60_pp,ROUND(SUM(n*m120)/SUM(n),3) mean120_pp,ROUND(SUM(n*m300)/SUM(n),3) mean300_pp,ROUND(AVG(m60),3) equal_game60_pp,ROUND(AVG(m120),3) equal_game120_pp,ROUND(AVG(m300),3) equal_game300_pp,SUM(overlap_violations) overlap_violations,(SELECT COUNT(*) FROM starts) candidate_contract_starts,(SELECT COUNT(*) FROM matched) complete_contract_starts,(SELECT COUNT(*) FROM event_windows) complete_event_starts
 FROM pergame
 UNION ALL
 SELECT event_id,1,n,contracts,ROUND(m60,3),ROUND(m120,3),ROUND(m300,3),NULL,NULL,NULL,overlap_violations,NULL,NULL,NULL FROM pergame ORDER BY event_id;
