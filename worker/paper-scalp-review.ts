import {scopedPaperKey,type PaperScope} from '../src/lib/scopedPaperScalpSession';
import {validateFundedPaperSession,reportFundedPaperCapital,haltFundedPaperSession} from '../src/lib/fundedPaperScalpSession';
import {createPaperScalpSqlStorage,type PaperScalpSqlDatabase} from '../src/lib/paperScalpSqlStorage';

type Env={CRON_SECRET?:unknown;PAPER_SCALP_DB?:unknown;INTELLIGENCE_DB?:unknown;SPORTS_NETWORK_DB?:unknown;PAPER_SCALP_REVIEW_ENABLED?:unknown;PAPER_SCALP_HALT_ENABLED?:unknown};
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
const unavailable=(error:string,status=503)=>reply({ok:false,error},status);

/** Dedicated paper store only. Never falls back to the production intelligence DB.
 * Review reads validated persisted evidence. Optional explicit operator halt cancels
 * paper orders only. This gateway cannot create a session, inject a trade, or poll an exchange.
 */
export async function paperScalpReviewGateway(request:Request,env:Env):Promise<Response>{
 if(request.method!=='GET'&&request.method!=='POST')
  return new Response(null,{status:405,headers:{...headers,Allow:'GET, POST'}});
 if(typeof env.CRON_SECRET!=='string'||env.CRON_SECRET.length<24||
  request.headers.get('authorization')!=='Bearer '+env.CRON_SECRET)return unavailable('UNAUTHORIZED',401);
 if(env.PAPER_SCALP_REVIEW_ENABLED!=='true')return unavailable('PAPER_REVIEW_DISABLED');
 if(request.method==='POST'){
  if(env.PAPER_SCALP_HALT_ENABLED!=='true')return unavailable('PAPER_HALT_DISABLED');
  if(request.headers.get('x-paper-control')!=='HALT_PAPER_ONLY')return unavailable('HALT_CONFIRMATION_REQUIRED',400);
 }
 const params=new URL(request.url).searchParams;
 const scope={venue:params.get('venue'),marketId:params.get('marketId'),outcomeId:params.get('outcomeId')};
 let key:string;
 try{key=scopedPaperKey(scope as PaperScope)}catch{return unavailable('INVALID_PAPER_SCOPE',400);}
 // Reject obvious binding aliases. Physical isolation still requires independent deployment evidence.
 if(env.PAPER_SCALP_DB&&(env.PAPER_SCALP_DB===env.INTELLIGENCE_DB||env.PAPER_SCALP_DB===env.SPORTS_NETWORK_DB))return unavailable('PAPER_BINDING_ALIAS_BLOCKED');
 const db=env.PAPER_SCALP_DB as PaperScalpSqlDatabase|undefined;
 if(!db||typeof db.prepare!=='function')return unavailable('ISOLATED_PAPER_DB_UNAVAILABLE');
 try{
  const storage=createPaperScalpSqlStorage(db);
  if(request.method==='POST'){
   const controlId=crypto.randomUUID();
   const result=await haltFundedPaperSession(storage,scope as PaperScope,controlId,Date.now());
   if(result.status!=='paper_halted')return unavailable('PAPER_HALT_NOT_COMMITTED',409);
   return reply({ok:true,status:'PAPER_HALTED',revision:result.revision,realOrdersPlaced:0,
    inventoryRetained:true,haltCommitted:true});
  }
  const state=await storage.read(key);
  if(state===null)return unavailable('PAPER_SESSION_NOT_FOUND',404);
  if(!validateFundedPaperSession(state)||state.marketId!==key)return unavailable('INVALID_FUNDED_SESSION');
  const capital=reportFundedPaperCapital(state);
  if(!capital)return unavailable('CAPITAL_RECONCILIATION_FAILED');
  const active=state.book.orders.filter(o=>o.status==='open'||o.status==='partially_filled');
  const completed=state.book.orders.filter(o=>o.status==='filled').length;
  return reply({ok:true,mode:'PERSISTED_PAPER_REFERENCE_REVIEW',scope:state.scope,revision:state.revision,
   sessionStatus:state.cycle.killSwitch||!state.cycle.enabled?'HALTED_OR_DISABLED':'PAPER_ENABLED',
   lastObservationAt:state.lastObservationMs?new Date(state.lastObservationMs).toISOString():null,
   lastProcessedAt:state.lastProcessedMs?new Date(state.lastProcessedMs).toISOString():null,
   capital,limits:state.capital,policy:state.policy,
   inventory:state.book.owned,orderCount:state.book.orders.length,fillCount:state.book.fills.length,completedOrders:completed,
   activeOrders:active.map(({id,side,limitPrice,quantity,filled,status})=>({id,side,limitPrice,quantity,filled,status})),
   recentOrders:state.book.orders.slice(-20).reverse().map(({id,side,limitPrice,quantity,filled,status})=>({id,side,limitPrice,quantity,filled,status})),
   recentFills:state.book.fills.slice(-20).reverse().map(({id,orderId,quantity,price})=>({id,orderId,quantity,price})),
   haltEnabled:env.PAPER_SCALP_HALT_ENABLED==='true',
   feeAssumptions:{buyPerContract:state.cycle.buyFeePerContract,sellPerContract:state.cycle.sellFeePerContract},
   liveFeedCertified:false,automaticPollingCertified:false,marketBehaviorLiveCertified:false,
   fillsVerified:false,portfolioCertified:false,profitabilityCertified:false,realOrdersPlaced:0,externalRequests:0});
 }catch{return unavailable('PAPER_STORE_UNAVAILABLE_OR_INVALID');}
}
