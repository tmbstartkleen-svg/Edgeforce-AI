-- EdgeForce retrospective price movement audit; not a trading backtest.
-- Sources: certified snapshot 2026-11-30-15362221701 and delta artifact 15366821977.
WITH prices AS MATERIALIZED (
 SELECT json_extract(payload_json,'$.eventId') AS event_id,
 json_extract(payload_json,'$.contractId') AS contract_id,
 json_extract(payload_json,'$.observedAtUnix') AS t,
 json_extract(payload_json,'$.price') AS p
 FROM ef_ref_record
 WHERE snapshot_id='2026-11-30-15362221701' AND kind='market_price'
 UNION ALL
 SELECT event_id,json_extract(payload_json,'$.contractId'),
 json_extract(payload_json,'$.observedAtUnix'),json_extract(payload_json,'$.price')
 FROM ef_ref_market_delta
 WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15366821977 AND kind='price'
), endpoints AS (
 SELECT event_id,contract_id,MAX(t) AS last_t FROM prices GROUP BY event_id,contract_id
), horizons(h) AS (VALUES(60),(120),(300)),
 windows AS (
 SELECT a.event_id,a.contract_id,h.h,a.p AS start_price,b.p AS end_price,
 CASE WHEN a.t+h.h>e.last_t THEN 'CENSORED' WHEN b.t IS NULL THEN 'MISSING' ELSE 'MATCHED' END AS status
 FROM prices a JOIN endpoints e USING(event_id,contract_id)
 CROSS JOIN horizons h
 LEFT JOIN prices b ON a.event_id=b.event_id AND a.contract_id=b.contract_id AND b.t=a.t+h.h
)
SELECT h,COUNT(*) AS samples,
 SUM(status='MATCHED') AS matched,
 SUM(status='MISSING') AS missing,
 SUM(status='CENSORED') AS censored,
 SUM(CASE WHEN status='MATCHED' AND end_price>start_price THEN 1 ELSE 0 END) AS up,
 SUM(CASE WHEN status='MATCHED' AND end_price<start_price THEN 1 ELSE 0 END) AS down,
 SUM(CASE WHEN status='MATCHED' AND end_price=start_price THEN 1 ELSE 0 END) AS unchanged,
 SUM(CASE WHEN status='MATCHED' AND start_price=0 THEN 1 ELSE 0 END) AS zero_baselines,
 SUM(CASE WHEN status='MATCHED' AND start_price>0 AND end_price-start_price+1e-12>=start_price*1/100.0 THEN 1 ELSE 0 END) AS up_ge_1pct,
 SUM(CASE WHEN status='MATCHED' AND start_price>0 AND end_price-start_price+1e-12>=start_price*2/100.0 THEN 1 ELSE 0 END) AS up_ge_2pct,
 SUM(CASE WHEN status='MATCHED' AND start_price>0 AND end_price-start_price+1e-12>=start_price*3/100.0 THEN 1 ELSE 0 END) AS up_ge_3pct,
 SUM(CASE WHEN status='MATCHED' AND start_price>0 AND end_price-start_price+1e-12>=start_price*4/100.0 THEN 1 ELSE 0 END) AS up_ge_4pct,
 SUM(CASE WHEN status='MATCHED' AND start_price>0 AND end_price-start_price+1e-12>=start_price*5/100.0 THEN 1 ELSE 0 END) AS up_ge_5pct,
 SUM(CASE WHEN status='MATCHED' AND start_price>0 AND end_price-start_price+1e-12>=start_price*6/100.0 THEN 1 ELSE 0 END) AS up_ge_6pct
FROM windows GROUP BY h ORDER BY h;
