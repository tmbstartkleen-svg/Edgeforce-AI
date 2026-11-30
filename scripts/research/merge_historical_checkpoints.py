"""Merge independently audited source checkpoints; never certify warehouse imports."""
import argparse
import hashlib
import json
import re
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

SCHEMA = 'EDGEFORCE_HISTORICAL_ARCHIVE_CHECKPOINT_V1'
LEAGUES = {'nba','nfl','cfb','mens_cbb','womens_cbb','nhl','mlb','wnba','epl','laliga','mls','ufc'}


def require(ok, label):
    if not ok:
        raise ValueError(label)


def canonical(row):
    return json.dumps(row, sort_keys=True, separators=(',', ':'), allow_nan=False)


def digest(s):
    return isinstance(s, str) and re.fullmatch(r'[a-f0-9]{64}', s) is not None


def day(s):
    require(isinstance(s, str) and date.fromisoformat(s).isoformat() == s and s.startswith('2026-'), 'date outside 2026')
    return s


def merge(checkpoints):
    parts, fixtures, summaries = defaultdict(dict), defaultdict(dict), defaultdict(dict)
    archive_hashes = set()
    for cp in checkpoints:
        require(cp['schema'] == SCHEMA and digest(cp['archiveSha256']), 'checkpoint schema or archive hash')
        require(all(cp[k] is False for k in ('warehouseImported','coverageComplete','calibrationEligible','executionEligible')), 'invalid checkpoint certification')
        require(cp['databaseReads'] == cp['databaseWrites'] == 0, 'non-offline checkpoint')
        require(len(cp['fixtures']) == cp['uniqueFixtures'] and len(cp['partitions']) == cp['datePartitions'], 'checkpoint counts')
        archive_hashes.add(cp['archiveSha256'])
        local_parts, local_fixtures = set(), set()
        for p in cp['partitions']:
            key = (p['league'], day(p['date']))
            require(key[0] in LEAGUES and key not in local_parts, 'duplicate or invalid partition')
            local_parts.add(key)
            require(p['coverageComplete'] is False and p['retryRequired'] is True, 'unverified completeness')
            require(len(p['returnedFixtureIds']) == len(set(p['returnedFixtureIds'])), 'duplicate partition fixture')
            tag = p['capture']
            require(isinstance(tag,str) and tag.startswith('capture_'), 'capture identity')
            require(tag not in parts[key] or canonical(parts[key][tag]) == canonical(p), 'same capture partition conflict')
            parts[key][tag] = p
        for f in cp['fixtures']:
            key = (f['league'], f['eventId'])
            require(key[0] in LEAGUES and re.fullmatch(r'\d+',key[1]) and key not in local_fixtures, 'duplicate or invalid fixture')
            local_fixtures.add(key)
            require((key[0],day(f['eventDateET'])) in local_parts and digest(f['sourceHash']), 'fixture provenance')
            require(f['importState'] == 'PENDING_WAREHOUSE_DEDUP' and type(f['completed']) is bool, 'fixture state')
            v = {k:v for k,v in f.items() if k not in ('summary','importState')}
            tag = f['sourceCapture']
            require(isinstance(tag,str) and tag.startswith('capture_'), 'fixture capture')
            require(tag not in fixtures[key] or canonical(fixtures[key][tag]) == canonical(v), 'same capture fixture conflict')
            fixtures[key][tag] = v
            if f['summary'] is not None:
                s = f['summary']; st = s['sourceCapture']
                require((s['league'],s['eventId']) == key and digest(s['sourceHash']), 'summary identity')
                require(type(s['rawPlayRows']) is int and s['rawPlayRows'] >= 0 and type(s['boxscorePresent']) is bool, 'summary shape')
                require(isinstance(st,str) and st.startswith('capture_'), 'summary capture')
                require(st not in summaries[key] or canonical(summaries[key][st]) == canonical(s), 'same capture summary conflict')
                summaries[key][st] = s
    require(bool(archive_hashes), 'no checkpoints')
    merged_parts = []
    for (league, dt), obs in sorted(parts.items()):
        rows = [obs[k] for k in sorted(obs)]
        ids = sorted({i for p in rows for i in p['returnedFixtureIds']})
        require(all((league,i) in fixtures for i in ids), 'orphan partition fixture')
        merged_parts.append(dict(league=league,date=dt,returnedFixtureIds=ids,observations=rows,coverageComplete=False,retryRequired=True))
    merged_fixtures = []
    for (league,eid), obs in sorted(fixtures.items()):
        rows = [obs[k] for k in sorted(obs)]
        details = [summaries[(league,eid)][k] for k in sorted(summaries[(league,eid)])]
        dates = sorted({r['eventDateET'] for r in rows})
        require(all(any(eid in p['returnedFixtureIds'] for p in parts[(league,d)].values()) for d in dates), 'fixture absent from partition')
        conflicts = []
        if len(dates) > 1: conflicts.append('EVENT_DATE_CONFLICT')
        if len({r['completed'] for r in rows}) > 1: conflicts.append('COMPLETION_STATE_CHANGED')
        if len({s['sourceHash'] for s in details}) > 1: conflicts.append('SUMMARY_REVISION_REVIEW')
        merged_fixtures.append(dict(league=league,eventId=eid,eventDatesET=dates,observations=rows,summaryObservations=details,reviewReasons=conflicts,importState='REVIEW_REQUIRED' if conflicts else 'PENDING_WAREHOUSE_DEDUP'))
    cursor = {l:(date.fromisoformat(max(d for x,d in parts if x==l))+timedelta(days=1)).isoformat() if any(x==l for x,d in parts) else '2026-01-01' for l in sorted(LEAGUES)}
    return dict(schema='EDGEFORCE_HISTORICAL_MERGE_V1',sourceArchiveHashes=sorted(archive_hashes),uniqueFixtures=len(merged_fixtures),datePartitions=len(merged_parts),summaryFixtures=sum(bool(x['summaryObservations']) for x in merged_fixtures),reviewRequired=sum(bool(x['reviewReasons']) for x in merged_fixtures),pendingWarehouseDedup=sum(not x['reviewReasons'] for x in merged_fixtures),forwardCursor=cursor,partitions=merged_parts,fixtures=merged_fixtures,warehouseImported=False,coverageComplete=False,calibrationEligible=False,executionEligible=False,databaseReads=0,databaseWrites=0)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('checkpoints',nargs='+',type=Path)
    a = p.parse_args()
    print(json.dumps(merge([json.loads(x.read_text()) for x in a.checkpoints]),sort_keys=True,indent=2))
