-- EPL historical three-outcome timestamp coverage, reference-only.
WITH p AS MATERIALIZED (
 SELECT event_id,json_extract(payload_json,'$.outcomeId') AS role,
 json_extract(payload_json,'$.observedAtUnix') AS t,
 json_extract(payload_json,'$.price') AS price
 FROM ef_ref_epl_price_delta
 WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15368463461 AND kind='price'
), groups AS (
 SELECT event_id,t,COUNT(*) AS n,COUNT(DISTINCT role) AS roles,SUM(price) AS total
 FROM p GROUP BY event_id,t
)
SELECT event_id,COUNT(*) AS observed_timestamps,
 SUM(n=3 AND roles=3) AS complete_exact_timestamp_sets,
 SUM(n<3 OR roles<3) AS incomplete_timestamps,
 SUM(n) AS price_samples,
 ROUND(AVG(CASE WHEN n=3 AND roles=3 THEN total END),6) AS mean_complete_set_price_sum
 FROM groups GROUP BY event_id ORDER BY event_id;
