"""Produce a resumable, reference-only import inventory from a saved capture ZIP."""
import argparse
import hashlib
import json
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile
from zoneinfo import ZoneInfo

ET = ZoneInfo('America/New_York')
LEAGUES = {'nba': 'basketball/nba', 'nfl': 'football/nfl', 'cfb': 'football/college-football', 'mens_cbb': 'basketball/mens-college-basketball', 'womens_cbb': 'basketball/womens-college-basketball', 'nhl': 'hockey/nhl', 'mlb': 'baseball/mlb', 'wnba': 'basketball/wnba', 'epl': 'soccer/eng.1', 'laliga': 'soccer/esp.1', 'mls': 'soccer/usa.1', 'ufc': 'mma/ufc'}


def require(ok, why):
    if not ok:
        raise ValueError(why)


def audit(path):
    path = Path(path)
    require(path.stat().st_size <= 150_000_000, 'archive too large')
    with ZipFile(path) as z:
        members = z.infolist()
        names = {x.filename for x in members}
        require(len(names) == len(members), 'duplicate archive paths')
        require(len(names) <= 10000 and sum(x.file_size for x in members) <= 1_000_000_000, 'archive expansion limit')
        def read(name):
            require(z.getinfo(name).file_size <= 20_000_000, 'oversized member')
            return z.read(name)
        def load(name):
            return json.loads(read(name))
        summary = load('SUMMARY.json')
        captures = summary['completed_runs']
        require(len(captures) == len(set(captures)), 'duplicate capture IDs')
        parts, events, details = defaultdict(dict), defaultdict(dict), defaultdict(dict)
        receipt_count = 0
        for run in captures:
            require(PurePosixPath(run).name == run and run.startswith('capture_'), 'invalid capture ID')
            base = 'captures/' + run + '/historical_2026/'
            if base + 'manifest.json' not in names:
                continue
            m, c = load(base + 'manifest.json'), load(base + 'context.json')
            require(m['schema'] == 'marketflow-2026-date-partitions-v1' and c['parent_run'] == run, 'manifest identity')
            require(set(m['batch']) == set(LEAGUES), 'unexpected league set')
            receipts = c['requests']
            require(len(receipts) == c['requests_attempted'] and len(receipts) <= 30, 'receipt count')
            scoreboards, summaries = {}, []
            for r in receipts:
                league = r['league']
                require(league in LEAGUES and r['kind'] in ('scoreboard', 'summary'), 'receipt scope')
                u = urlsplit(r['url'])
                require(u.scheme == 'https' and u.netloc == 'site.api.espn.com' and u.path == '/apis/site/v2/sports/' + LEAGUES[league] + '/' + r['kind'], 'receipt source')
                if not r['ok']:
                    continue
                name = r['file']
                require(PurePosixPath(name).name == name and r['status'] == 200, 'receipt path/status')
                raw = read(base + 'raw/' + name)
                require(hashlib.sha256(raw).hexdigest() == r['sha256'], 'response hash mismatch')
                receipt_count += 1
                d = json.loads(raw)
                if r['kind'] == 'scoreboard':
                    require(league not in scoreboards, 'duplicate league scoreboard')
                    scoreboards[league] = (d, r, parse_qs(u.query))
                else:
                    summaries.append((league, d, r, parse_qs(u.query)))
            for league, p in m['batch'].items():
                day = date.fromisoformat(p['date_et_query'])
                require(day.year == 2026, 'partition outside 2026')
                key = (league, day.isoformat())
                require(run not in parts[key], 'duplicate partition within capture')
                ids = []
                outside = []
                if league in scoreboards:
                    d, r, q = scoreboards[league]
                    require(q.get('dates') == [day.strftime('%Y%m%d')], 'scoreboard date mismatch')
                    raw_ids = [str(e['id']) for e in d['events']]
                    require(raw_ids == [str(i) for i in p['event_ids']] and len(raw_ids) == len(set(raw_ids)) == p['discovered_fixtures'], 'fixture count or identity mismatch')
                    for e in d['events']:
                        eid = str(e['id'])
                        et = datetime.fromisoformat(e['date'].replace('Z', '+00:00')).astimezone(ET).date()
                        if et != day:
                            outside.append(eid)
                            continue
                        ids.append(eid)
                        identity = (league, eid)
                        record = dict(league=league, eventId=eid, eventDateET=et.isoformat(), completed=e.get('status', {}).get('type', {}).get('completed') is True, sourceCapture=run, sourceHash=r['sha256'])
                        require(run not in events[identity], 'duplicate fixture within capture')
                        events[identity][run] = record
                parts[key][run] = dict(league=league, date=day.isoformat(), capture=run, scoreboardHashVerified=league in scoreboards, returnedFixtureIds=ids, outsideDateIds=outside, coverageComplete=False, retryRequired=True)
            for league, d, r, q in summaries:
                event = str(d.get('header', {}).get('id', ''))
                require(event and q.get('event') == [event], 'summary event mismatch')
                key = (league, event)
                require(run not in details[key], 'duplicate summary within capture')
                plays = d.get('plays')
                box = d.get('boxscore')
                details[key][run] = dict(league=league,eventId=event,sourceCapture=run,sourceHash=r['sha256'],rawPlayRows=len(plays) if isinstance(plays,list) else 0,boxscorePresent=isinstance(box,dict) and bool(box.get('players')))
        require(set(details) <= set(events), 'summary has no verified scoreboard fixture in archive')
        merged_parts = []
        for (league, dt), obs in sorted(parts.items()):
            rows = [obs[k] for k in sorted(obs)]
            ids = sorted({i for p in rows for i in p['returnedFixtureIds']})
            merged_parts.append(dict(league=league,date=dt,returnedFixtureIds=ids,observations=rows,coverageComplete=False,retryRequired=True))
        merged_fixtures = []
        for (league,eid), obs in sorted(events.items()):
            rows = [obs[k] for k in sorted(obs)]
            summaries = [details[(league,eid)][k] for k in sorted(details[(league,eid)])]
            dates = sorted({r['eventDateET'] for r in rows})
            require(all(eid in parts[(league,r['eventDateET'])][r['sourceCapture']]['returnedFixtureIds'] for r in rows), 'fixture absent from source partition')
            conflicts = []
            if len(dates) > 1: conflicts.append('EVENT_DATE_CONFLICT')
            if len({r['completed'] for r in rows}) > 1: conflicts.append('COMPLETION_STATE_CHANGED')
            if len({r['sourceHash'] for r in summaries}) > 1: conflicts.append('SUMMARY_REVISION_REVIEW')
            merged_fixtures.append(dict(league=league,eventId=eid,eventDatesET=dates,observations=rows,summaryObservations=summaries,reviewReasons=conflicts,importState='REVIEW_REQUIRED' if conflicts else 'PENDING_WAREHOUSE_DEDUP'))
        latest = {league: max((d for l,d in parts if l==league), default=None) for league in LEAGUES}
        cursor = {league:(date.fromisoformat(d)+timedelta(days=1)).isoformat() if d else '2026-01-01' for league,d in latest.items()}
        archive_hash = hashlib.sha256(path.read_bytes()).hexdigest()
        return dict(schema='EDGEFORCE_HISTORICAL_MERGE_V1',sourceArchiveHashes=[archive_hash],completedCaptureCount=len(captures),verifiedHistoricalResponses=receipt_count,uniqueFixtures=len(merged_fixtures),datePartitions=len(merged_parts),partitionObservations=sum(len(x['observations']) for x in merged_parts),summaryFixtures=sum(bool(x['summaryObservations']) for x in merged_fixtures),summaryObservations=sum(len(x['summaryObservations']) for x in merged_fixtures),reviewRequired=sum(bool(x['reviewReasons']) for x in merged_fixtures),pendingWarehouseDedup=sum(not x['reviewReasons'] for x in merged_fixtures),forwardCursor=cursor,partitions=merged_parts,fixtures=merged_fixtures,warehouseImported=False,coverageComplete=False,calibrationEligible=False,executionEligible=False,databaseReads=0,databaseWrites=0)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive', type=Path)
    args = p.parse_args()
    print(json.dumps(audit(args.archive), sort_keys=True, indent=2))
