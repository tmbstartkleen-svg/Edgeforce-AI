"""Run the three pinned source audits locally; never certify live or database readiness."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

SPECS = (
    ('basketball', 'basketball_batch3_offline_audit.py', '3a1655babf38b171cbb2203a624c0d347fcf61de', 15370390008, 'EDGEFORCE_OFFLINE_BASKETBALL_BATCH3_AUDIT_V1'),
    ('football_hockey', 'multisport_batch2_offline_audit.py', 'f9b12eec985896f4a3a74418d8fcc30512e25b3d', 15370866247, 'EDGEFORCE_MULTISPORT_OFFLINE_AUDIT_V1'),
    ('soccer', 'epl_price_offline_audit.py', '0fac5f219d1d2c0905d5e5840624f82852da0f97', 15368463461, 'EDGEFORCE_EPL_OFFLINE_AUDIT_V1'),
)


def require(ok, label):
    if not ok:
        raise ValueError(label)


def run(archives, scripts):
    audits = {}
    for lane, filename, blob, artifact, schema in SPECS:
        script = scripts / filename
        source = script.read_bytes()
        require(hashlib.sha1(b'blob ' + str(len(source)).encode() + b'\0' + source).hexdigest() == blob, lane + ': script hash mismatch')
        path = archives / ('github-actions-artifact-%s.zip' % artifact)
        require(path.is_file(), lane + ': missing archive')
        child = subprocess.run([sys.executable, '-I', str(script), str(path)], check=True, capture_output=True, timeout=30)
        require(len(child.stdout) <= 100000, lane + ': oversized output')
        report = json.loads(child.stdout)
        require(report['schema'] == schema and report['sourceArtifact'] == artifact, lane + ': receipt mismatch')
        require(report['databaseReads'] == report['databaseWrites'] == 0, lane + ': non-offline receipt')
        require(report['calibrationEligible'] is False and report['executionEligible'] is False, lane + ': invalid eligibility')
        require(report.get('checksPassed', True) is True, lane + ': failed checks')
        audits[lane] = {'scriptBlob': blob, 'report': report}
    b = audits['basketball']['report']
    f = audits['football_hockey']['report']
    s = audits['soccer']['report']
    games = {'nba': b['counts']['nba_games'], 'ncaab': b['counts']['ncaab_games'],
             **{k: v['games'] for k, v in f['bySport'].items()}, 'epl': s['games']}
    require(sum(games.values()) == b['counts']['games'] + f['games'] + s['games'], 'game count mismatch')
    return {'schema': 'EDGEFORCE_UNIFIED_OFFLINE_RESEARCH_V1', 'status': 'SOURCE_AUDITS_PASSED',
            'gamesBySport': games, 'games': sum(games.values()), 'lanes': audits,
            'basketballDerivedRecords': b['derivedRecordCount'], 'footballHockeyStatLines': f['statLines'],
            'soccerPriceRows': s['priceRows'], 'soccerActionPairs': s['actionPairs'],
            'databaseReads': 0, 'databaseWrites': 0, 'liveAuthVerified': False,
            'd1PersistenceVerified': False, 'calibrationEligible': False, 'executionEligible': False,
            'coverageScope': 'Three pinned historical source batches only; not full-season or live coverage.'}


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive_directory', type=Path)
    a = p.parse_args()
    print(json.dumps(run(a.archive_directory.resolve(), Path(__file__).resolve().parent), indent=2, sort_keys=True))
