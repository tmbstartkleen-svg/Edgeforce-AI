import {verifyLockedWorkspacePreview} from './workspace-preview-check.mjs';
const base=String(process.env.PREVIEW_URL||'').replace(/\/$/,'');
const expected=process.env.EXPECTED_APP_VERSION||'119.0.0';
const expectedModel=process.env.EXPECTED_MODEL_VERSION||'edgeforce-v119';
const expectedCommit=process.env.GITHUB_SHA||process.env.EXPECTED_PREVIEW_COMMIT||'';
if((expectedCommit&&!/^[a-f0-9]{40}$/.test(expectedCommit))||(process.env.CI==='true'&&!expectedCommit))throw Error('Valid expected preview commit required');
if(!/^https:\/\//.test(base))throw new Error('PREVIEW_URL must be https');

async function get(path){
 const res=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(10000)});
 const text=await res.text();
 let body=null;try{body=JSON.parse(text)}catch{}
 return {res,body,text};
}

let last='';
let platform404Count=0;
let healthIdentity=null;
for(let i=0;i<20;i++){
 try{
  const live=await get('/api/health/live');
  if(live.res.ok&&live.body?.live===true&&live.body?.version===expected){
   const health=await get('/api/health');
   if(!health.res.ok)throw new Error('health endpoint failed');
   if(health.body?.version!==expected)throw new Error(`health version mismatch: ${health.body?.version}; expected ${expected}`);
   if(health.body?.modelVersion!==expectedModel)throw new Error(`model mismatch: ${health.body?.modelVersion}; expected ${expectedModel}`);
   if(expectedCommit&&health.body?.deploymentCommit!==expectedCommit)throw Error('Hosted preview deployment commit mismatch');
   healthIdentity={version:expected,modelVersion:health.body.modelVersion,deploymentCommit:health.body.deploymentCommit??null};
   break;
  }
  const platform404=live.res.status===404&&/<!DOCTYPE html>|<html/i.test(live.text)&&/cloudflare/i.test(live.text);
  platform404Count=platform404?platform404Count+1:0;
  if(platform404Count>=3)throw new Error('Cloudflare preview hostname is not serving the deployed Worker (platform HTML 404). Check temporary deployment URL extraction and deployment activation; this is not an application health route failure. URL='+base);
  last=`live status=${live.res.status} content-type=${live.res.headers.get('content-type')||'unknown'} body=${live.text.slice(0,240)}`;
 }catch(error){
  last=String(error);
  if(last.includes('Cloudflare preview hostname is not serving'))throw error;
 }
 await new Promise(resolve=>setTimeout(resolve,3000));
}
if(!healthIdentity)throw new Error('Cloudflare hosted preview did not become healthy: '+last);
const workspace=await verifyLockedWorkspacePreview(base);
console.log(JSON.stringify({ok:true,preview:base,...healthIdentity,exactCommitVerified:!!expectedCommit,workspace}));
