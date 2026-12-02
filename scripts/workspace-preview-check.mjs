/** Hosted read-only smoke for the locked operations shell. No token, provider
 * request, authenticated data access, database mutation or wager submission. */
export const protectedWorkspaceRoutes=[
 ['/api/operations/remote-dashboard','NOT_CONFIGURED'],
 ['/api/operations/sportsbook-opportunities','AUTH_NOT_CONFIGURED'],
 ['/api/operations/provider-archive-review','AUTH_NOT_CONFIGURED'],
 ['/api/operations/in-game-review','AUTH_NOT_CONFIGURED'],
 ['/api/operations/sports-evidence','AUTH_NOT_CONFIGURED'],
 ['/api/operations/portfolio-review','PORTFOLIO_AUTH_UNCONFIGURED'],
 ['/api/operations/prediction-catalog','AUTH_NOT_CONFIGURED'],
 ['/api/operations/prediction-orderbooks','AUTH_NOT_CONFIGURED'],
 ['/api/operations/prediction-watches',null],
 ['/api/operations/prediction-launch-audit','OWNER_AUTH_NOT_CONFIGURED'],
 ['/api/operations/paper-scalp-review',null],
 ['/api/operations/workspace-release-review','AUTH_NOT_CONFIGURED']
];
export async function verifyLockedWorkspacePreview(base,{fetchImpl=fetch}={}){
 const origin=new URL(base);
 if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)
  throw Error('Preview must be an HTTPS origin');
 const get=path=>fetchImpl(new URL(path,origin),{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
 const shell=await get('/operations/dashboard');
 if(shell.status!==200||!/text\/html/i.test(shell.headers.get('content-type')||''))throw Error('Hosted operations shell unavailable');
 const html=await shell.text();
 const required=['Operator authentication','Arbitrage Finder','Odds Screen','In-Game Monitor','Portfolio EV','Paper Scalping','Sportsbook Coverage','Release Readiness','Connect to view your operational data'];
 if(required.some(marker=>!html.includes(marker))||!html.includes('type="password"'))
  throw Error('Hosted locked operations shell missing expected controls');
 const checks=[];
 for(const [path,missingAuthError] of protectedWorkspaceRoutes){
  const res=await get(path);
  if(!/no-store/i.test(res.headers.get('cache-control')||''))throw Error(path+' missing no-store');
  if(!/application\/json/i.test(res.headers.get('content-type')||''))throw Error(path+' missing JSON auth refusal');
  const body=await res.json();
  const rejected=body?.ok===false&&((res.status===401&&body.error==='UNAUTHORIZED')||
   (missingAuthError!==null&&res.status===503&&body.error===missingAuthError));
  if(!rejected)throw Error(path+' did not refuse unauthenticated access');
  checks.push({path,status:res.status});
 }
 return {mode:'LOCKED_WORKSPACE_HTTP_SMOKE',shellHttpStatus:200,checks,
  authenticatedDataVerified:false,visualRenderingVerified:false,liveCoverageCertified:false,productionPromotionAuthorized:false};
}
