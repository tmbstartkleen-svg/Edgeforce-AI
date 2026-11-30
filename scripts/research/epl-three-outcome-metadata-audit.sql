-- Retrospective EPL metadata-only completeness audit. No execution or profitability claims.
WITH games AS (
 SELECT event_id,payload_json AS g FROM ef_ref_epl_market_metadata
 WHERE snapshot_id='2026-11-30-15362221701' AND source_artifact=15369461685
), responses AS (
 SELECT event_id,g,r.value AS r FROM games JOIN json_each(g,'$.responses') r
 WHERE json_extract(r.value,'$.status')=200 AND json_extract(r.value,'$.eventSlugMatches')=1
), candidates AS (
 SELECT event_id,g,r,c.value AS c,
 CASE WHEN json_extract(c.value,'$.question') LIKE 'Will % end in a draw?' THEN 'DRAW'
 WHEN json_extract(c.value,'$.question') LIKE 'Will '||json_extract(g,'$.teams[0].name')||' FC win on %' OR json_extract(c.value,'$.question') LIKE 'Will '||json_extract(g,'$.teams[0].name')||' win on %' THEN 'HOME'
 WHEN json_extract(c.value,'$.question') LIKE 'Will '||json_extract(g,'$.teams[1].name')||' FC win on %' OR json_extract(c.value,'$.question') LIKE 'Will '||json_extract(g,'$.teams[1].name')||' win on %' THEN 'AWAY'
 ELSE 'UNRESOLVED' END AS role
 FROM responses JOIN json_each(r,'$.candidates') c
), checks AS (
 SELECT *,
 CASE WHEN json_extract(c,'$.marketType')='moneyline'
 AND json_extract(c,'$.closed')=1 AND json_extract(c,'$.tokenCount')=2
 AND json_extract(c,'$.tokenIdsDistinct')=1
 AND json_extract(c,'$.outcomes[0]')='Yes' AND json_extract(c,'$.outcomes[1]')='No'
 AND unixepoch(json_extract(r,'$.eventStartTime'))=unixepoch(json_extract(g,'$.fixture.startAt'))
 AND unixepoch(replace(json_extract(c,'$.gameStartTime'),'+00','+00:00'))=unixepoch(json_extract(g,'$.fixture.startAt'))
 AND instr(json_extract(c,'$.description'),'first 90 minutes of regular play plus stoppage time')>0
 AND instr(json_extract(c,'$.description'),'If the game is postponed, this market will remain open until the game has been completed.')>0
 AND instr(json_extract(c,'$.description'),'If the game is canceled entirely, with no make-up game, this market will resolve '||CASE WHEN role='DRAW' THEN 'to "Yes".' ELSE '"No".' END)>0
 AND role IN ('HOME','DRAW','AWAY') THEN 1 ELSE 0 END AS checks_pass
 FROM candidates
)
SELECT games.event_id,COUNT(checks.c) AS candidate_count,COALESCE(SUM(checks_pass),0) AS passing_basic_checks,
 COUNT(DISTINCT CASE WHEN checks_pass=1 THEN role END) AS distinct_roles
 FROM games LEFT JOIN checks USING(event_id)
 GROUP BY games.event_id ORDER BY games.event_id;
