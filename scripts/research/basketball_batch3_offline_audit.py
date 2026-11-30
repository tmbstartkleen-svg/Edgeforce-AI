"""Audit the pinned batch-3 source artifact locally, never certify D1 persistence."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

MEMBER = 'basketball-evidence-batch3.json'
SHA256 = '5c35844a1948c5a02609be4a5ad9c2cc1708f40a500f47086c695462a1c5585e'
EXCLUDED = ('nba', '401810617')
EXPECTED = dict(games=11, nba_games=5, ncaab_games=6, actions=5248,
                action_player_links=5720, minute_states=485, players=315)


def require(condition, label):
    if not condition:
        raise ValueError(label)


def audit(path):
    require(path.stat().st_size <= 20_000_000, 'archive size limit')
    with ZipFile(path) as archive:
        members = [x for x in archive.infolist() if x.filename == MEMBER]
        require(len(members) == 1 and members[0].file_size <= 10_000_000,
                'missing, duplicate or oversized source member')
        raw = archive.read(members[0])
    digest = hashlib.sha256(raw).hexdigest()
    require(digest == SHA256, 'source hash mismatch')
    data = json.loads(raw)
    require(data['schema'] == 'EDGEFORCE_BASKETBALL_EVIDENCE_BATCH3_V1', 'schema')
    require(len(data['results']) == 12, 'source fixture count')
    counts = dict.fromkeys(EXPECTED, 0)
    seen = set()
    excluded = []
    for entry in data['results']:
        f, a, b = (entry[k] for k in ('fixture', 'action', 'box'))
        sport, event = f['sport'], f['providerEventId']
        key = (sport, event)
        require(sport in ('nba', 'ncaab') and key not in seen, 'fixture identity')
        seen.add(key)
        require(a['sport'] == b['sport'] == sport and a['eventId'] == b['eventId'] == event,
                'source fixture mismatch')
        if key == EXCLUDED:
            require(b['ok'] is False and b['reason'] == 'PLAYER_IDENTITY_DUPLICATE_OR_INVALID',
                    'unexpected excluded fixture status')
            excluded.append(dict(sport=sport, eventId=event, reason=b['reason']))
            continue
        require(a['ok'] is True and b['ok'] is True, 'incomplete fixture')
        require(a['finalScoreReconciles'] is True and b['pointsReconciled'] is True,
                'unreconciled fixture')
        require(a['calibrationEligible'] is False and a['executionEligible'] is False,
                'action eligibility')
        counts['games'] += 1
        counts[sport + '_games'] += 1
        plays = set()
        for play in a['actions']:
            pid = play['playId']
            require(play['eventId'] == event and isinstance(pid, str) and pid and pid not in plays,
                    'invalid or duplicate action identity')
            plays.add(pid)
            require(play['playerStatDeltas'] is None, 'unverified stat delta')
            require(len(play['playerIds']) == len(set(play['playerIds'])), 'duplicate player link')
            counts['action_player_links'] += len(play['playerIds'])
        counts['actions'] += len(plays)
        minutes = set()
        for state in a['minuteStates']:
            bucket = (state['period'], state['minuteIndex'])
            require(state['eventId'] == event and bucket not in minutes, 'invalid minute bucket')
            require(state['firstPlayId'] in plays and state['lastPlayId'] in plays, 'orphan minute action')
            require(state['classification'] == 'OBSERVED_ACTION_BUCKET_NOT_MINUTE_CLOSE', 'minute label')
            minutes.add(bucket)
        counts['minute_states'] += len(minutes)
        players = set()
        for row in b['rows']:
            pid = row['playerId']
            require(row['sport'] == sport and row['eventId'] == event and pid not in players,
                    'invalid player identity')
            players.add(pid)
            require(all(row[k] is False for k in ('calibrationEligible', 'asOfFeaturesEligible', 'executionEligible')),
                    'player eligibility')
            if row['status'] == 'PLAYED':
                require(all(type(row[k]) is int and row[k] >= 0 for k in ('points', 'rebounds', 'assists', 'pra')),
                        'invalid player stats')
                require(row['pra'] == row['points'] + row['rebounds'] + row['assists'], 'PRA mismatch')
            elif row['status'] == 'DNP':
                require(all(row[k] is None for k in ('minutesSeconds', 'points', 'rebounds', 'assists', 'pra')),
                        'DNP stats must be null')
            else:
                raise ValueError('unknown player status')
        counts['players'] += len(players)
    require(len(excluded) == 1 and counts == EXPECTED, 'source counts mismatch: ' + str(counts))
    return dict(schema='EDGEFORCE_OFFLINE_BASKETBALL_BATCH3_AUDIT_V1', sourceArtifact=15370390008,
                sourceMember=MEMBER, sourceSha256=digest, counts=counts,
                derivedRecordCount=sum(counts[k] for k in ('games', 'actions', 'action_player_links', 'minute_states', 'players')),
                excluded=excluded, checksPassed=True, databaseReads=0, databaseWrites=0,
                d1PersistenceVerified=False, calibrationEligible=False, executionEligible=False,
                classification='SOURCE_ARTIFACT_INTEGRITY_ONLY')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    print(json.dumps(audit(args.archive), indent=2, sort_keys=True))
