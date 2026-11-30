'use client';
import {useEffect,useRef,useState} from 'react';
import {evidenceNotification} from '@/lib/intelligence-core/evidence-notification-policy.mjs';
const script='/operations/evidence-notifications-sw.js',scope='/operations/';
export default function EvidenceNotificationControls({status}:{status:string|null}){
 const [message,setMessage]=useState('Device notifications are off. Background push is not configured.');
 const [prepared,setPrepared]=useState(false),[busy,setBusy]=useState(false);
 const registration=useRef<ServiceWorkerRegistration|null>(null),generation=useRef(0);
 useEffect(()=>()=>{generation.current++;registration.current=null;},[]);
 async function prepare(){
  if(!window.isSecureContext||!('serviceWorker' in navigator)||!('Notification' in window)){setMessage('Device notifications are unavailable in this browser. On iPhone, open the installed Home Screen web app.');return;}
  const g=++generation.current;setBusy(true);setPrepared(false);
  try{
   const existing=await navigator.serviceWorker.getRegistration(scope);
   const expected=new URL(script,location.origin).href,expectedScope=new URL(scope,location.origin).href;
   if(existing&&(existing.scope!==expectedScope||[existing.active,existing.waiting,existing.installing].some(w=>w&&w.scriptURL!==expected)))throw Error('OTHER_WORKER_PRESENT');
   const r=existing??await navigator.serviceWorker.register(script,{scope});
   if(g!==generation.current)return;
   registration.current=r;setPrepared(true);setMessage('Notification worker registered. Wait for activation if necessary, then use the device test button.');
  }catch{if(g===generation.current)setMessage('Notification setup unavailable or another worker owns this scope. No existing worker was replaced.');}
  finally{if(g===generation.current)setBusy(false);}
 }
 async function notify(test:boolean){
  const r=registration.current;
  if(!r?.active||r.active.state!=='activated'){setMessage('Notification worker is not active yet. Try the test again after activation.');return;}
  if(!('Notification' in window)){setMessage('Notifications are unavailable.');return;}
  const payload=test?{title:'EdgeForce device test',body:'Local notification test only. No market signal.',tag:'edgeforce-device-test'}:evidenceNotification(status);
  if(!payload){setMessage('Read current evidence before requesting a status notice.');return;}
  const g=++generation.current;setBusy(true);
  try{
   // Permission request starts inside the explicit button gesture, before any await.
   const permission=Notification.permission==='default'?await Notification.requestPermission():Notification.permission;
   if(g!==generation.current)return;
   if(permission!=='granted'){setMessage('Notification permission was not granted. No notice requested.');return;}
   await r.showNotification(payload.title,{body:payload.body,tag:payload.tag});
   if(g===generation.current)setMessage('Local notification requested. Confirm it appeared on your device; background delivery is not tested.');
  }catch{if(g===generation.current)setMessage('The device rejected the local notification request.');}
  finally{if(g===generation.current)setBusy(false);}
 }
 return <div className="efops-panel">
  <h3>Device notification test</h3>
  <p>Manual local notices only. No server push, automatic alerts, credentials or trade instructions. On supported iPhones, use the installed Home Screen web app.</p>
  <div className="efops-panel-head">
   <button className="efops-action" type="button" disabled={busy} onClick={()=>void prepare()}>Prepare device</button>
   <button className="efops-action" type="button" disabled={busy||!prepared} onClick={()=>void notify(true)}>Test notification</button>
   <button className="efops-action" type="button" disabled={busy||!prepared||!evidenceNotification(status)} onClick={()=>void notify(false)}>Show evidence notice</button>
  </div>
  <p role="status">{message}</p>
 </div>;
}
