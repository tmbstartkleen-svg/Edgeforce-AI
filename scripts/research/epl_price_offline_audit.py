import json, hashlib, sys, zipfile
from collections import defaultdict
from datetime import datetime
from decimal import Decimal
from pathlib import Path

DIGEST = '8dbd4ad02b41e555a4bb0fae8ae1c7c47bb10b9f87ac9e2c9d33b78eab9c1b00'
ROLES = {'HOME', 'DRAW', 'AWAY'}

def require(ok, label):
    if not ok:
        raise ValueError(label)

def audit(path):
    require(Path(path).stat().st_size <= 20000000, 'archive size')
    with zipfile.ZipFile(path) as z:
        members = [i for i in z.infolist() if i.filename == 'epl-price-reference.json']
        require(len(members) == 1 and members[0].file_size <= 10000000, 'member')
        raw = z.read(members[0])
    require(hashlib.sha256(raw).hexdigest() == DIGEST, 'archive hash')
    d = json.loads(raw, parse_float=Decimal)
    require(d['schema'] == 'EDGEFORCE_EPL_PRICE_REFERENCE_V1', 'schema')
    flags = ['marketIdentityCertified','marketAvailabilityVerified','calibrationEligible','executionEligible','fillEvidence']
    games, prices, pairs, exact, below, actions, complete = set(),0,0,0,0,0,0
    lag_counts = {15:0,30:0,60:0}
    per_game = []
    for g in d['results']:
        event = g['eventId']
        require(event not in games and event == g['fixture']['providerEventId'], 'event identity')
        games.add(event)
        require(all(g[k] is False for k in flags), 'event flags')
        require(len(g['observations']) == 3 and {o['role'] for o in g['observations']} == ROLES, 'outcomes')
        candidates = {c['role']:c for c in g['candidates']}
        require(len(g['candidates']) == 3 and set(candidates) == ROLES, 'candidates')
        require(len({c['yesToken'] for c in candidates.values()}) == 3, 'distinct contracts')
        maps, aligned = {}, defaultdict(dict)
        gp = ga = 0
        receipts = {r['sha256'] for r in g['requests'] if r['status'] == 200}
        for o in g['observations']:
            role = o['role']; c = candidates[role]; m = {}
            require(o['contractId'] == c['yesToken'], 'contract mapping')
            for p in o['points']:
                t = p['observedAtUnix']; v = p['price']
                require(type(t) is int and t not in m and 0 <= v <= 1, 'price identity/range')
                require(p['venue'] == 'POLYMARKET_GLOBAL' and p['eventId'] == event and p['contractId'] == o['contractId'] and p['outcomeId'] == role, 'price mapping')
                require(p['rulesHash'] == c['rulesHash'] and p['receiptSha256'] in receipts and p['identityEvidenceHash'] in receipts, 'receipt mapping')
                require(p['availableNotBeforeUnix'] == t and p['executable'] is False and p['fillEvidence'] is False and all(p[k] is None for k in ('bid','ask','volume')), 'reference-only')
                m[t] = v; gp += 1
            maps[role] = m
            for a in o['alignment']['rows']:
                t = a['marketObservedAtUnix']; at = int(datetime.fromisoformat(a['actionWallClockAt'].replace('Z','+00:00')).timestamp())
                require(a['eventId'] == event and a['contractId'] == o['contractId'] and a['venue'] == 'POLYMARKET_GLOBAL', 'pair mapping')
                require(t in m and a['price'] == m[t] and 1 <= at-t <= 60 and at-t == a['lagSeconds'], 'strict prior pair')
                require(a['classification'] == 'RETROSPECTIVE_REFERENCE_ONLY' and a['liveAvailabilityVerified'] is False and a['fillEvidence'] is False, 'pair flags')
                key = (a['playId'], at)
                require(role not in aligned[key], 'duplicate action role')
                aligned[key][role] = at-t; ga += 1
        shared = set.intersection(*(set(m) for m in maps.values()))
        sums = [sum(m[t] for m in maps.values()) for t in shared]
        exact += len(shared); below += sum(s < 1 for s in sums)
        for a in aligned.values():
            if set(a) == ROLES:
                complete += 1
                for k in lag_counts: lag_counts[k] += max(a.values()) <= k
        prices += gp; pairs += ga; actions += len(aligned)
        per_game.append(dict(eventId=event,priceRows=gp,actionPairs=ga,exactTriples=len(shared),belowOneReferenceSums=sum(s<1 for s in sums)))
    require((len(games),prices,pairs)==(5,1740,252), 'count mismatch')
    return dict(schema='EDGEFORCE_EPL_OFFLINE_AUDIT_V1',sourceArtifact=15368463461,sourceSha256=DIGEST,games=len(games),priceRows=prices,actionPairs=pairs,distinctActionTimes=actions,completeThreeOutcomeActions=complete,completeWithinSeconds=lag_counts,exactTriples=exact,belowOneReferenceSums=below,perGame=per_game,venue='POLYMARKET_GLOBAL',databaseReads=0,databaseWrites=0,rawResponsesIndependentlyVerified=False,**dict.fromkeys(flags,False))

if __name__ == '__main__':
    print(json.dumps(audit(sys.argv[1]),indent=2,sort_keys=True))
