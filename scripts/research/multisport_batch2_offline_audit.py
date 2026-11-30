"""Validate the pinned NFL, NCAAF and NHL archive without D1 or network access."""
import argparse
import hashlib
import json
import re
from collections import Counter, defaultdict
from pathlib import Path
from zipfile import ZipFile

MEMBER = 'multisport-stat-evidence.json'
DIGEST = 'b8cb595658012b90f401aa10e986bc746cf64eb09283f7475a68cee6ca5b2de0'
EXPECTED = {'nfl': (4, 317, 258, 0), 'ncaaf': (4, 298, 245, 5), 'nhl': (4, 152, 152, 0)}
FLAGS = ('calibrationEligible', 'asOfFeaturesEligible', 'executionEligible', 'completeStatsVerified', 'statTotalsReconciled')
PATHS = {'nfl': 'football/nfl', 'ncaaf': 'football/college-football', 'nhl': 'hockey/nhl'}


def require(ok, label):
    if not ok:
        raise ValueError(label)


def audit(path):
    require(path.stat().st_size <= 20_000_000, 'archive too large')
    with ZipFile(path) as z:
        members = [x for x in z.infolist() if x.filename == MEMBER]
        require(len(members) == 1 and members[0].file_size <= 10_000_000, 'invalid archive member')
        raw = z.read(members[0])
    require(hashlib.sha256(raw).hexdigest() == DIGEST, 'source hash mismatch')
    data = json.loads(raw)
    require(data['schema'] == 'EDGEFORCE_MULTISPORT_STAT_REFERENCE_V1', 'schema mismatch')
    require(all(data['summary'][k] is False for k in FLAGS), 'invalid summary eligibility')
    events, identities, games, lines, rejected = set(), set(), Counter(), Counter(), Counter()
    players = defaultdict(set)
    for g in data['results']:
        sport, event = g['sport'], g['eventId']
        require(sport in EXPECTED and re.fullmatch(r'\d+', event) and (sport, event) not in events, 'invalid event')
        events.add((sport, event)); games[sport] += 1
        require(g['ok'] is True and g['finalIdentityVerified'] is True and g['reason'] == 'FINAL_GAME_PROVIDER_STAT_LINES', 'game identity not verified in source')
        require(all(g[k] is False for k in FLAGS), 'game eligibility')
        require(g['sourceUrl'] == 'https://site.api.espn.com/apis/site/v2/sports/' + PATHS[sport] + '/summary?event=' + event, 'source URL')
        require(re.fullmatch(r'[a-f0-9]{64}', g['rawResponseSha256']) and type(g['rawResponseBytes']) is int and g['rawResponseBytes'] > 0, 'source receipt metadata')
        blocks = {}
        for b in g['blocks']:
            key = (b['teamId'], b['blockKey'], b['sourceBlockIndex'])
            require(key not in blocks and len(b['labels']) == len(set(b['labels'])), 'invalid source block')
            require(type(b['sourceAthleteRows']) is int and b['sourceAthleteRows'] >= 0, 'invalid block count')
            blocks[key] = b
        retained = Counter()
        for r in g['rows']:
            block = (r['teamId'], r['blockKey'], r['sourceBlockIndex'])
            key = (sport, event, r['teamId'], r['playerId'], r['blockKey'])
            require(r['sport'] == sport and r['eventId'] == event and key not in identities and re.fullmatch(r'\d+', r['playerId']), 'invalid or duplicate stat identity')
            identities.add(key)
            require(block in blocks and r['labels'] == blocks[block]['labels'] and r['category'] == blocks[block]['category'], 'orphan or mismatched stat block')
            require(set(r['values']) == set(r['labels']) and all(isinstance(v, str) for v in r['values'].values()), 'stat field mismatch')
            require(r['status'] == 'REPORTED_STAT_LINE' and r['classification'] == 'RETROSPECTIVE_PROVIDER_STAT_LINE' and r['receivedAt'] == g['receivedAt'], 'line provenance mismatch')
            require(all(r[k] is False for k in FLAGS), 'stat eligibility')
            retained[block] += 1; lines[sport] += 1; players[sport].add((event, r['playerId']))
        require(all(retained[k] <= b['sourceAthleteRows'] for k,b in blocks.items()), 'block row overflow')
        missing = sum(b['sourceAthleteRows'] - retained[k] for k,b in blocks.items())
        require(type(g['rejected']) is int and g['rejected'] == missing, 'rejected row reconciliation')
        rejected[sport] += missing
    by_sport = {}
    for s, expected in EXPECTED.items():
        actual = (games[s], lines[s], len(players[s]), rejected[s])
        require(actual == expected, 'sport count mismatch: ' + s)
        by_sport[s] = dict(zip(('games','statLines','playerGameIdentities','rejectedRows'), actual))
    return {'schema':'EDGEFORCE_MULTISPORT_OFFLINE_AUDIT_V1','sourceArtifact':15370866247,'sourceSha256':DIGEST,'bySport':by_sport,'games':len(events),'statLines':len(identities),'rejectedRows':sum(rejected.values()),'checksPassed':True,'databaseReads':0,'databaseWrites':0,'rawProviderResponsesIndependentlyVerified':False,'d1PersistenceVerified':False,**dict.fromkeys(FLAGS,False)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    print(json.dumps(audit(args.archive), indent=2, sort_keys=True))
