import {explicitBinaryPrices,observedIdentity,referenceBook} from '../intelligence-core/prediction-observation-evidence.mjs';
type GammaMarket={
 id?:string;
 question?:string;
 title?:string;
 category?:string;
 outcomes?:string|string[];
 outcomePrices?:string|Array<string|number>;
 volume?:string|number;
 volumeNum?:number;
 liquidity?:string|number;
 bestBid?:string|number;
 bestAsk?:string|number;
 endDate?:string;
 end_date_iso?:string;
 closed?:boolean;
 active?:boolean;
};

export async function fetchPublicPolymarket(){
 if(process.env.POLYMARKET_ENABLED==='false')return {ok:false,source:'Polymarket',contracts:[],error:'Polymarket public feed disabled'};
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),8000);
 try{
  const url=process.env.POLYMARKET_GAMMA_URL||'https://gamma-api.polymarket.com/markets?closed=false&limit=500&order=volumeNum&ascending=false';
  const res=await fetch(url,{headers:{Accept:'application/json'},cache:'no-store',signal:controller.signal});
  if(!res.ok)return {ok:false,source:'Polymarket',contracts:[],error:`HTTP ${res.status}`};
  const rows=await res.json() as GammaMarket[];
  const contracts=(Array.isArray(rows)?rows:[]).flatMap(row=>{
   if(!row||row.closed===true||row.active===false)return [];
   const id=observedIdentity(row.id),title=observedIdentity(row.question??row.title);
   const prices=explicitBinaryPrices(row.outcomes,row.outcomePrices);
   if(!id||!title||!prices)return [];
   const {yes,no}=prices;
   const volume=Number(row.volumeNum??row.volume??0);
   const liquidity=Number(row.liquidity??0);
   // Gamma bid/ask orientation is not certified for reversed outcome order.
   // Keep the observed pair as a reference; do not attach an ambiguous book.
   const {bid,ask}=referenceBook(undefined,undefined);
   return [{
    id,title,
    category:String(row.category||'Polymarket'),
    yesProbability:yes,noProbability:no,noProbabilityKind:'OBSERVED_REFERENCE' as const,modelProbability:yes,probabilityDifference:0,
    volume:Number.isFinite(volume)&&volume>0?volume:undefined,
    liquidity:Number.isFinite(liquidity)&&liquidity>0?liquidity:undefined,
    bidProbability:bid,
    askProbability:ask,
    expiresAt:String(row.endDate||row.end_date_iso||'')||undefined,
    source:'Polymarket',
    venueType:'PREDICTION_EXCHANGE' as const
   }];
  });
  return {ok:contracts.length>0,source:'Polymarket',contracts,error:contracts.length?undefined:'No public markets returned'};
 }catch(error){
  return {ok:false,source:'Polymarket',contracts:[],error:error instanceof Error?error.message:'Polymarket request failed'};
 }finally{clearTimeout(timer)}
}
