"""Exact-artifact staging-only retrospective research importer.
No production, provider requests, credential logging, forecasts, or order routes.
"""
import argparse, hashlib, json, os, pathlib, sqlite3, urllib.request, urllib.error, zipfile
from datetime import datetime

ACCOUNT='de9b84b39940a0b5b622ae5d27b415dc'
DB='882a6b98-2577-48a4-b7cc-21e49c9cc649'
NAME='edgeforce-intelligence-staging'
SNAP='2026-11-30-15362221701'
SOURCES=[
 (15360889401,46389143276,'495ca51300a2132d2b9679ca403a2e546892610a','7961586c84f4d41c3e8e2db3a0933c623939d07a7e79ada397c02177dd7f6ef0','fixture-checkpoint.json','5d039a1c16931061cdef6333219678341080d7e4f8d4beb6bdb86b96457817ee',{'fixture-checkpoint.json','fixture-summary.json'}),
 (15362221701,46389403446,'8b9062281738d86aeecbec09586f378dbad5b683','e0286880ba9d0b155cfbc14f7d28abc9f79fbcfae73c00fc3f2b782c2fe1d531','action-checkpoint.json','db38cc510ce4f700ead56b7432234987ad205fd87160b6fa95156e56a075779b',{'action-checkpoint.json','action-summary.json'}),
 (15360501698,46384993246,'9c74aa0034c08a9f3fc845bddf11c86485c20710','b46be828da47b7bec81ba8c80be66d938557b58eb6495d905e0d02ab4a4b6901','historical-market-evidence.json','4258f3ef080bbfe198ecafb47d7f744d460383fc4e159a372913a83d06cab9ae',{'historical-market-evidence.json'})
]
COUNTS={'partition_attempt':112,'fixture':428,'action_game':12,'game_action':5473,'action_player':6043,'observed_minute':533,'market_price':286,'action_price_reference':941}
sha=lambda b:hashlib.sha256(b).hexdigest()
js=lambda x:json.dumps(x,ensure_ascii=True,separators=(',',':'),sort_keys=True,allow_nan=False)
def require(test,reason):
 if not test: raise RuntimeError(reason)
def load():
 data=[]
 for aid,run,head,digest,member,memberhash,members in SOURCES:
  m=json.loads(pathlib.Path(f'{aid}.json').read_text())
  p=pathlib.Path(f'{aid}.zip')
  require(m['id']==aid and m['workflow_run']['id']==run and m['workflow_run']['head_sha']==head and not m['expired'],'artifact identity')
  require(p.stat().st_size<=2_000_000 and m['digest']=='sha256:'+digest and sha(p.read_bytes())==digest,'artifact digest')
  with zipfile.ZipFile(p) as z:
   require(set(z.namelist())==members and len(z.namelist())==len(members),'archive members')
   require(z.getinfo(member).file_size<=8_000_000,'archive member size')
   raw=z.read(member);require(sha(raw)==memberhash,'member digest')
   data.append(json.loads(raw))
 return data
# Every detail belongs to the existing immutable snapshot and an exact source.
SCHEMA="""CREATE TABLE IF NOT EXISTS ef_ref_record (
 snapshot_id TEXT NOT NULL REFERENCES ef_ref_snapshot(snapshot_id),
 kind TEXT NOT NULL CHECK(kind IN ('partition_attempt','fixture','action_game','game_action','action_player','observed_minute','market_price','action_price_reference')),
 row_key TEXT NOT NULL, artifact_id INTEGER NOT NULL,
 parent_kind TEXT, parent_key TEXT, secondary_kind TEXT, secondary_key TEXT,
 payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 row_sha256 TEXT NOT NULL CHECK(length(row_sha256)=64),
 CHECK((parent_kind IS NULL)=(parent_key IS NULL)),
 CHECK((secondary_kind IS NULL)=(secondary_key IS NULL)),
 PRIMARY KEY(snapshot_id,kind,row_key),
 FOREIGN KEY(snapshot_id,artifact_id) REFERENCES ef_ref_source(snapshot_id,artifact_id),
 FOREIGN KEY(snapshot_id,parent_kind,parent_key) REFERENCES ef_ref_record(snapshot_id,kind,row_key),
 FOREIGN KEY(snapshot_id,secondary_kind,secondary_key) REFERENCES ef_ref_record(snapshot_id,kind,row_key)
)"""
MARKER="""CREATE TABLE IF NOT EXISTS ef_ref_import_verification (
 snapshot_id TEXT PRIMARY KEY REFERENCES ef_ref_snapshot(snapshot_id),
 record_count INTEGER NOT NULL, record_set_sha256 TEXT NOT NULL,
 verified_at TEXT NOT NULL, classification TEXT NOT NULL CHECK(classification='RETROSPECTIVE_REFERENCE_ONLY'),
 calibration_eligible INTEGER NOT NULL CHECK(calibration_eligible=0),
 execution_eligible INTEGER NOT NULL CHECK(execution_eligible=0)
)"""
COLS='snapshot_id,kind,row_key,artifact_id,parent_kind,parent_key,secondary_kind,secondary_key,payload_json,row_sha256'
def build():
 manifest,actions,market=load()
 require(manifest['schema']=='EDGEFORCE_2026_REFERENCE_MANIFEST_V1' and manifest['completeCoverageVerified'] is False,'manifest')
 require(actions['schema']=='EDGEFORCE_CUMULATIVE_ACTION_REFERENCE_V1' and actions['summary']['calibrationEligible'] is False,'action archive')
 require(market['schema']=='V281_PUBLIC_MARKET_HISTORY_PROBE_V1' and market['executionEligible'] is False and market['marketIdentityCertified'] is False,'market archive')
 rows=[]; seen=set()
 def add(kind,key,aid,payload,parent=None,secondary=None):
  k=js(key); ident=(kind,k)
  require(ident not in seen,'duplicate record')
  for link in (parent,secondary):
   if link: require((link[0],js(link[1])) in seen,'missing parent')
  fields=(SNAP,kind,k,aid,parent[0] if parent else None,js(parent[1]) if parent else None,secondary[0] if secondary else None,js(secondary[1]) if secondary else None,js(payload))
  require(len(fields[-1].encode())<100000,'oversize row payload')
  rows.append((*fields,sha(js(fields).encode())));seen.add(ident)
 latest={}
 for a in manifest['attempts']:
  require(a['capture']['completeCoverageVerified'] is False,'fixture coverage claim')
  add('partition_attempt',[a['index'],a['receiptHash']],SOURCES[0][0],a);latest[a['index']]=a
 for a in latest.values():
  for f in a['capture']['fixtures']:
   add('fixture',[f['sport'],f['providerEventId']],SOURCES[0][0],f,('partition_attempt',[a['index'],a['receiptHash']]))
 for g in actions['results']:
  s,e=g['sport'],g['eventId']
  require(g['ok'] and g['finalScoreReconciles'] and g['calibrationEligible'] is False and g['executionEligible'] is False,'game evidence')
  add('action_game',[s,e],SOURCES[1][0],{k:v for k,v in g.items() if k not in ['actions','minuteStates']},('fixture',[s,e]))
  for a in g['actions']:
   require(a['eventId']==e and a['playerStatDeltas'] is None,'action identity')
   key=[s,e,a['playId']]
   add('game_action',key,SOURCES[1][0],a,('action_game',[s,e]))
   for p in a['playerIds']:add('action_player',key+[p],SOURCES[1][0],{'playerId':p},('game_action',key))
  for m in g['minuteStates']:add('observed_minute',[s,e,m['period'],m['minuteIndex']],SOURCES[1][0],m,('action_game',[s,e]))
 for series in market['observations']:
  for p in series['points']:
   require(p['executable'] is False and p['fillEvidence'] is False and 0<=p['price']<=1,'price evidence')
   add('market_price',[p['venue'],p['contractId'],p['observedAtUnix']],SOURCES[2][0],p,('fixture',[p['sport'],p['eventId']]))
 for series in market['observations']:
  for a in series['alignment']['rows']:
   require(a['liveAvailabilityVerified'] is False and a['fillEvidence'] is False,'alignment evidence')
   t=datetime.fromisoformat(a['actionWallClockAt'].replace('Z','+00:00')).timestamp()
   require(t-a['marketObservedAtUnix']==a['lagSeconds'] and 1<=a['lagSeconds']<=60,'alignment chronology')
   key=['nba',a['eventId'],a['playId']]
   add('action_price_reference',key+[a['venue'],a['contractId']],SOURCES[2][0],a,('game_action',key),('market_price',[a['venue'],a['contractId'],a['marketObservedAtUnix']]))
 actual={k:sum(r[1]==k for r in rows) for k in COUNTS}
 require(actual==COUNTS and len(rows)==13828,'unexpected archive counts')
 return rows
def verify_local(rows):
 c=sqlite3.connect(':memory:');c.execute('PRAGMA foreign_keys=ON')
 c.execute('CREATE TABLE ef_ref_snapshot(snapshot_id TEXT PRIMARY KEY)')
 c.execute('CREATE TABLE ef_ref_source(snapshot_id TEXT, artifact_id INTEGER, PRIMARY KEY(snapshot_id,artifact_id))')
 c.execute('INSERT INTO ef_ref_snapshot VALUES(?)',(SNAP,))
 c.executemany('INSERT INTO ef_ref_source VALUES(?,?)',[(SNAP,s[0]) for s in SOURCES])
 c.execute(SCHEMA)
 c.executemany('INSERT INTO ef_ref_record('+COLS+') VALUES('+','.join(['?']*10)+')',rows)
 require(c.execute('PRAGMA foreign_key_check').fetchall()==[] and c.execute('PRAGMA integrity_check').fetchone()==('ok',),'local relational integrity')
 expected=sorted(rows,key=lambda r:(r[1],r[2]))
 require(c.execute('SELECT '+COLS+' FROM ef_ref_record ORDER BY kind,row_key').fetchall()==expected,'local exact reconciliation')
 return expected
def remote(rows,expected,digest):
 token=os.environ.get('CLOUDFLARE_D1_API_TOKEN')
 require(bool(token),'dedicated D1 token absent')
 require(os.environ.get('CLOUDFLARE_ACCOUNT_ID')==ACCOUNT,'account mismatch')
 base='https://api.cloudflare.com/client/v4/accounts/'+ACCOUNT+'/d1/database/'+DB
 reads=writes=0
 def request(suffix,body=None):
  nonlocal reads,writes
  req=urllib.request.Request(base+suffix,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'},method='POST' if body is not None else 'GET')
  try:
   with urllib.request.urlopen(req,timeout=30) as res: result=json.load(res)
  except urllib.error.HTTPError as e:
   try: codes=[x.get('code') for x in json.loads(e.read(16000)).get('errors',[])]
   except Exception: codes=[]
   raise RuntimeError('D1 HTTP '+str(e.code)+' codes '+str(codes)) from None
  require(result.get('success') is True,'D1 unsuccessful response')
  if body is not None:
   for x in result['result']:
    require(x.get('success') is True,'D1 unsuccessful statement')
    reads+=int(x.get('meta',{}).get('rows_read',0))
    writes+=int(x.get('meta',{}).get('rows_written',0))
   require(writes<=50000 and reads<=200000,'conservative import budget exceeded')
  return result['result']
 def query(sql,params=()):
  return request('/query',{'sql':sql,'params':list(params)})[0].get('results',[])
 db=request('')
 require(db['uuid']==DB and db['name']==NAME,'not approved staging database')
 require(query('SELECT snapshot_id,fixture_count,action_count,classification,calibration_eligible,execution_eligible FROM ef_ref_snapshot WHERE snapshot_id=?',[SNAP])==[{'snapshot_id':SNAP,'fixture_count':428,'action_count':5473,'classification':'RETROSPECTIVE_REFERENCE_ONLY','calibration_eligible':0,'execution_eligible':0}],'staging snapshot mismatch')
 src=query('SELECT artifact_id,run_id,zip_sha256,member,member_sha256 FROM ef_ref_source WHERE snapshot_id=? ORDER BY artifact_id',[SNAP])
 require(src==sorted([dict(artifact_id=s[0],run_id=s[1],zip_sha256=s[3],member=s[4],member_sha256=s[5]) for s in SOURCES],key=lambda r:r['artifact_id']),'staging source lineage mismatch')
 query(SCHEMA);query(MARKER)
 # Read existing row hashes to avoid rewriting identical rows, and stop on conflict.
 def readback(hash_only=False):
  got=[];after_kind='';after_key=''
  columns='kind,row_key,row_sha256' if hash_only else COLS
  while True:
   q=query('SELECT '+columns+' FROM ef_ref_record WHERE snapshot_id=? AND (kind>? OR (kind=? AND row_key>?)) ORDER BY kind,row_key LIMIT 32',[SNAP,after_kind,after_kind,after_key])
   if not q:break
   got.extend(q);require(len(got)<=len(expected),'unexpected extra rows')
   after_kind=q[-1]['kind'];after_key=q[-1]['row_key']
  return got
 known={(r[1],r[2]):r[-1] for r in expected}
 existing={}
 for r in readback(True):
  k=(r['kind'],r['row_key']);require(known.get(k)==r['row_sha256'],'existing conflicting record');existing[k]=r['row_sha256']
 pending=[r for r in rows if (r[1],r[2]) not in existing]
 print(json.dumps({'existing':len(existing),'pending':len(pending)}),flush=True)
 # Ten columns, ten records max per SQL statement (100 bindings).
 # Keep each HTTP batch below 400 KB and execute parent-first.
 batch=[]
 def flush():
  if batch:request('/query',{'batch':batch});batch.clear()
 for i in range(0,len(pending),10):
  chunk=pending[i:i+10]
  st={'sql':'INSERT INTO ef_ref_record('+COLS+') VALUES '+','.join(['('+','.join(['?']*10)+')']*len(chunk))+' ON CONFLICT(snapshot_id,kind,row_key) DO NOTHING','params':[v for row in chunk for v in row]}
  if batch and (len(batch)>=20 or len(json.dumps(batch+[st]).encode())>400000):flush()
  require(len(json.dumps(st).encode())<=400000,'request exceeds cap')
  batch.append(st)
 flush()
 got=[tuple(r[k] for k in COLS.split(',')) for r in readback()]
 require(got==expected,'exact remote readback mismatch')
 require(query('PRAGMA foreign_key_check')==[],'remote foreign-key violation')
 query("INSERT INTO ef_ref_import_verification VALUES (?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'RETROSPECTIVE_REFERENCE_ONLY',0,0) ON CONFLICT(snapshot_id) DO NOTHING",[SNAP,len(expected),digest])
 marker=query('SELECT record_count,record_set_sha256,calibration_eligible,execution_eligible FROM ef_ref_import_verification WHERE snapshot_id=?',[SNAP])
 require(marker==[{'record_count':len(expected),'record_set_sha256':digest,'calibration_eligible':0,'execution_eligible':0}],'remote verification marker mismatch')
 return {'remoteVerified':True,'remoteRecords':len(got),'rowsReadReported':reads,'rowsWrittenReported':writes,'newRecords':len(pending),'foreignKeyViolations':0}
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--remote',action='store_true');args=ap.parse_args()
 rows=build();expected=verify_local(rows);digest=sha(js(expected).encode())
 report={'schema':'EDGEFORCE_STAGING_REFERENCE_IMPORT_V1','snapshotId':SNAP,'classification':'RETROSPECTIVE_REFERENCE_ONLY','counts':COUNTS,'recordCount':len(rows),'recordSetSha256':digest,'localIntegrityVerified':True,'remoteVerified':False,'calibrationEligible':False,'executionEligible':False,'productionWrites':0,'paidOddsRequests':0}
 pathlib.Path('staging-import-verification.json').write_text(json.dumps(report,indent=2))
 print(json.dumps(report),flush=True)
 if args.remote:
  report.update(remote(rows,expected,digest))
  pathlib.Path('staging-import-verification.json').write_text(json.dumps(report,indent=2))
  print(json.dumps(report),flush=True)
if __name__=='__main__':main()
