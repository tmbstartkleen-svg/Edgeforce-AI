import test from 'node:test';
import assert from 'node:assert/strict';
import {buildNbaExchangeSlate,readNbaExchangeSeries,readNbaExchangeSlate,summarizeNbaSettlementReview} from '../scripts/nba-exchange-slate.mjs';

const date='2026-12-03';
const start='2026-12-04T00:30:00Z';
const eventTicker='KXNBAGAME-26DEC03WASMIA';
const eventSlug='nba-was-mia-2026-12-03';
const marketSlug='aec-'+eventSlug;
const espnGame={id:'123',date:start,status:{type:{state:'pre'}},competitions:[{competitors:[
 {homeAway:'home',team:{abbreviation:'MIA'}},{homeAway:'away',team:{abbreviation:'WSH'}}
]}]};
const kalshiEvent={series_ticker:'KXNBAGAME',event_ticker:eventTicker,markets:['WAS','MIA'].map(code=>({
 ticker:eventTicker+'-'+code,event_ticker:eventTicker,status:'active',market_type:'binary',
 occurrence_datetime:'2026-12-04T03:30:00Z'
}))};
const sides=[
 {id:'128',tradable:true,long:true,team:{abbreviation:'mia'}},
 {id:'217',tradable:true,long:false,team:{abbreviation:'was'}}
];
const polyMarket={slug:marketSlug,active:true,closed:false,status:'MARKET_STATUS_OPEN',
 sportsMarketType:'basketball_team_full_game_winner',marketType:'moneyline',gameStartTime:start,marketSides:sides};
const polyEvent={slug:eventSlug,startDate:start,active:true,closed:false,teams:[{abbreviation:'was'},{abbreviation:'mia'}],markets:[polyMarket]};
const data={espn:{events:[espnGame]},kalshi:{events:[kalshiEvent],cursor:''},polymarketUS:{events:[polyEvent]}};

test('matches Eastern games across UTC midnight using both team codes and each exchange identity',()=>{
 const report=buildNbaExchangeSlate(date,data);
 assert.equal(report.bothVenues,1);
 assert.equal(report.games[0].eventId,'espn:nba:123');
 assert.deepEqual(report.games[0].kalshi.tickerByTeam,{WAS:eventTicker+'-WAS',MIA:eventTicker+'-MIA'});
 assert.deepEqual(report.games[0].polymarketUS.long,{team:'MIA',outcomeId:'128'});
 assert.deepEqual(report.games[0].polymarketUS.short,{team:'WAS',outcomeId:'217'});
 assert.equal(report.settlementEquivalenceVerified,false);
 assert.equal(buildNbaExchangeSlate('2026-12-04',data).scheduledGames,0);
});

test('marks venue gaps and ambiguous identities without guessing from incomplete lists',()=>{
 const report=buildNbaExchangeSlate(date,{...data,
  kalshi:{events:[kalshiEvent,kalshiEvent],cursor:'more'},
  polymarketUS:{events:[{...polyEvent,markets:[{...polyMarket,gameStartTime:'2026-12-04T00:45:00Z'}]}]}
 });
 assert.equal(report.sourceStatus.kalshi,'PARTIAL');
 assert.equal(report.games[0].kalshi.status,'AMBIGUOUS');
 assert.equal(report.games[0].polymarketUS.status,'NO_CONFIRMED_MATCH');
 assert.equal(report.bothVenues,0);
 assert.equal(buildNbaExchangeSlate(date,{...data,polymarketUS:null}).games[0].polymarketUS.status,'SOURCE_UNAVAILABLE');
 const duplicateFixture=buildNbaExchangeSlate(date,{...data,espn:{events:[espnGame,{...espnGame,id:'124'}]}});
 assert.ok(duplicateFixture.games.every(game=>game.kalshi.status==='AMBIGUOUS'));
});

function listingsWithTerms(){
 const kMarkets=kalshiEvent.markets.map(market=>({...market,rules_primary:market.ticker+' winner rule',
  rules_secondary:'Fixture postponement rule'}));
 const pMarket={...polyMarket,description:'Fixture full-game outcome description',
  contractTermsUrl:'https://example.test/aec.pdf'};
 return {...data,kalshi:{events:[{...kalshiEvent,markets:kMarkets}]},
  polymarketUS:{events:[{...polyEvent,markets:[pMarket]}]}};
}

test('retains source terms for exact matched outcomes and flags them for review',()=>{
 const listings=listingsWithTerms();
 const pMarket=listings.polymarketUS.events[0].markets[0];
 const result=buildNbaExchangeSlate(date,listings,{includeTerms:true});
 const game=result.games[0];
 assert.equal(game.settlementReview,'REVIEW_REQUIRED');
 assert.equal(game.kalshi.termsByTeam.WAS.primary,eventTicker+'-WAS winner rule');
 assert.equal(game.polymarketUS.terms.reference,pMarket.contractTermsUrl);
 assert.match(game.polymarketUS.terms.fingerprint,/^[a-f0-9]{64}$/);
 assert.equal(buildNbaExchangeSlate(date,listings,{includeTerms:true}).games[0].polymarketUS.terms.fingerprint,
  game.polymarketUS.terms.fingerprint);
 pMarket.description+=' updated';
 assert.notEqual(buildNbaExchangeSlate(date,listings,{includeTerms:true}).games[0].polymarketUS.terms.fingerprint,
  game.polymarketUS.terms.fingerprint);
 assert.equal(result.settlementEquivalenceVerified,false);
});

test('settlement review tracks changes only on the same venue contract and outcome',()=>{
 const listings=listingsWithTerms();
 const snap=()=>buildNbaExchangeSlate(date,listings,{includeTerms:true});
 const first=snap();
 const stable=summarizeNbaSettlementReview([first,snap()]);
 assert.ok(stable.every(row=>row.status==='REVIEW_REQUIRED'&&row.completeSamples===2));
 listings.kalshi.events[0].markets[0].rules_secondary+=' revised';
 const terms=summarizeNbaSettlementReview([first,snap()]);
 assert.deepEqual(terms.find(row=>row.team==='WAS').changedVenues,['Kalshi']);
 assert.equal(terms.find(row=>row.team==='WAS').status,'TERMS_CHANGED');
 assert.equal(terms.find(row=>row.team==='MIA').status,'REVIEW_REQUIRED');
 const market=listings.polymarketUS.events[0].markets[0];
 market.marketSides=market.marketSides.map(side=>side.long?{...side,id:'900'}:side);
 const identity=summarizeNbaSettlementReview([first,snap()]).find(row=>row.team==='MIA');
 assert.equal(identity.status,'IDENTITY_CHANGED');
 assert.deepEqual(identity.evidence.map(row=>row.identity.polymarketOutcomeId),['128','900']);
 assert.deepEqual(identity.changedVenues,[]);
 const incomplete=summarizeNbaSettlementReview([first,{...first,games:[]}]);
 assert.ok(incomplete.every(row=>row.status==='EVIDENCE_INCOMPLETE'&&row.completeSamples===1));
});

test('flags missing rules independently of market discovery and rejects ambiguous term evidence',()=>{
 const incomplete=buildNbaExchangeSlate(date,data,{includeTerms:true}).games[0];
 assert.equal(incomplete.settlementReview,'TERMS_INCOMPLETE');
 assert.equal(incomplete.kalshi.termsByTeam.MIA.fingerprint,null);
 const ambiguous=buildNbaExchangeSlate(date,{...data,kalshi:{events:[kalshiEvent,kalshiEvent]}},{includeTerms:true}).games[0];
 assert.equal(ambiguous.settlementReview,'UNMATCHED_MARKETS');
 assert.equal(ambiguous.kalshi.termsByTeam,undefined);
 assert.equal(buildNbaExchangeSlate(date,data).games[0].settlementReview,undefined);
});

test('captures published series fees and market metadata without certifying participant fees',async()=>{
 const seriesUrl='https://api.elections.kalshi.com/trade-api/v2/series/KXNBAGAME';
 const calls=[];
 const withFees={...polyEvent,markets:[{...polyMarket,feeCoefficient:'0.11'}]};
 const fetchImpl=async raw=>{
  const url=new URL(raw);
  calls.push(raw);
  if(raw===seriesUrl)return Response.json({series:{ticker:'KXNBAGAME',fee_type:'quadratic_with_maker_fees',fee_multiplier:1}});
  if(url.hostname==='site.api.espn.com')return Response.json(data.espn);
  if(url.hostname==='gateway.polymarket.us')return Response.json({events:[withFees]});
  return Response.json({events:[{...kalshiEvent,fee_type_override:'quadratic',fee_multiplier_override:0}]});
 };
 const report=await readNbaExchangeSlate(date,{fetchImpl,includeFees:true});
 assert.equal(calls.length,4);
 assert.ok(calls.includes(seriesUrl));
 assert.deepEqual(report.feeEvidence.kalshiSeries,{seriesTicker:'KXNBAGAME',sourceUrl:seriesUrl,
  feeType:'quadratic_with_maker_fees',feeMultiplier:1,status:'CAPTURED'});
 assert.deepEqual(report.games[0].kalshi.eventFeeOverride,{feeType:'quadratic',feeMultiplier:0,status:'CAPTURED'});
 assert.deepEqual(report.games[0].polymarketUS.feeMetadata,{marketCoefficient:.11,status:'CAPTURED',accountFeeVerified:false});
 assert.equal(report.feeEvidence.feeSchedulesVerified,false);
});

test('leaves missing market fees and mismatched series inputs unresolved',()=>{
 const report=buildNbaExchangeSlate(date,{...data,
  kalshiSeries:{series:{ticker:'OTHER',fee_type:'quadratic',fee_multiplier:1}}},{includeFees:true});
 assert.equal(report.feeEvidence.kalshiSeries.status,'IDENTITY_MISMATCH');
 assert.equal(report.feeEvidence.kalshiSeries.feeMultiplier,null);
 assert.equal(report.games[0].kalshi.eventFeeOverride.status,'NOT_REPORTED');
 assert.equal(report.games[0].polymarketUS.feeMetadata.marketCoefficient,null);
 assert.equal(report.feeEvidence.feeSchedulesVerified,false);
});

test('only reads official public endpoints and confirms positive size on both sides',async()=>{
 const calls=[];
 const fetchImpl=async(raw,options)=>{
  const url=new URL(raw);
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.deepEqual(Object.keys(options.headers),['Accept']);
  calls.push(url);
  if(url.hostname==='site.api.espn.com')return Response.json(data.espn);
  if(url.pathname.endsWith('/events'))return Response.json(url.hostname==='gateway.polymarket.us'?data.polymarketUS:data.kalshi);
  if(url.hostname==='api.elections.kalshi.com')return Response.json({
   orderbook_fp:{yes_dollars:[['0.40','5.25'],['0.50','0']]},
   orderbook:{no:[[55,2],'52']}
  });
  return Response.json({marketData:{marketSlug,state:'MARKET_STATE_OPEN',transactTime:start,
   bids:[{px:{currency:'USD',value:'0.45'},qty:'3'}],
   offers:[{px:{currency:'USD',value:'0.48'},qty:'5'},{px:{currency:'CAD',value:'0.48'},qty:'5'}]
  }});
 };
 const received=Date.parse(start)+1250;
 const result=await readNbaExchangeSlate(date,{fetchImpl,includeBooks:true,now:()=>received});
 assert.equal(calls.length,6);
 assert.equal(result.gamesWithTwoSidedDepth,1);
 assert.equal(result.games[0].bookAudit.kalshi.WAS.yesDepthLevels,1);
 assert.equal(result.games[0].bookAudit.kalshi.WAS.noDepthLevels,1);
 assert.equal(result.games[0].bookAudit.polymarketUS.offers,1);
 const {kalshi,polymarketUS}=result.games[0].bookAudit;
 assert.deepEqual(kalshi.WAS.bestAsk,{pricePerPayoutDollar:.45,availableSize:2});
 assert.deepEqual(kalshi.WAS.bestBid,{pricePerPayoutDollar:.4,availableSize:5.25});
 assert.equal(kalshi.WAS.sourceBookTime,null);
 assert.equal(kalshi.WAS.receivedAt,new Date(received).toISOString());
 assert.deepEqual(polymarketUS.outcomes.long,{team:'MIA',outcomeId:'128',
  bestBid:{pricePerPayoutDollar:.45,availableSize:3},bestAsk:{pricePerPayoutDollar:.48,availableSize:5},askSource:'LONG_OFFER'
 });
 assert.deepEqual(polymarketUS.outcomes.short,{team:'WAS',outcomeId:'217',
  bestBid:{pricePerPayoutDollar:.52,availableSize:5},bestAsk:{pricePerPayoutDollar:.55,availableSize:3},askSource:'OPPOSITE_LONG_BID'
 });
 assert.equal(polymarketUS.sourceBookAgeMs,1250);
 assert.equal(result.ordersPlaced,0);
 assert.equal(result.paidOddsApiCreditsSpent,0);
});

test('withholds conflicting top levels and keeps receipt time distinct from an invalid source clock',async()=>{
 const received=Date.parse(start);
 const fetchImpl=async raw=>{
  const url=new URL(raw);
  if(url.hostname==='site.api.espn.com')return Response.json(data.espn);
  if(url.pathname.endsWith('/events'))return Response.json(url.hostname==='gateway.polymarket.us'?data.polymarketUS:data.kalshi);
  if(url.hostname==='api.elections.kalshi.com')return Response.json({
   orderbook_fp:{yes_dollars:[['0.60','5']],no_dollars:[['0.45','4'],['0.45','3']]}
  });
  return Response.json({marketData:{marketSlug,state:'MARKET_STATE_OPEN',transactTime:new Date(received+1).toISOString(),
   bids:[{px:{currency:'USD',value:'0.50'},qty:'3'}],offers:[{px:{currency:'USD',value:'0.47'},qty:'2'}]
  }});
 };
 const r=await readNbaExchangeSlate(date,{fetchImpl,includeBooks:true,now:()=>received});
 const {kalshi,polymarketUS}=r.games[0].bookAudit;
 assert.equal(r.gamesWithTwoSidedDepth,0);
 assert.equal(kalshi.WAS.status,'INCONSISTENT_BOOK');
 assert.equal(kalshi.WAS.bestAsk,null);
 assert.equal(polymarketUS.status,'INCONSISTENT_BOOK');
 assert.equal(polymarketUS.outcomes,null);
 assert.equal(polymarketUS.receivedAt,new Date(received).toISOString());
 assert.equal(polymarketUS.sourceBookTime,null);
});

test('compares consecutive books for the same outcome and does not bridge a missing book',async()=>{
 const clock=Date.parse(start);
 let sample=0;
 const waits=[];
 const fetchImpl=async raw=>{
  const url=new URL(raw);
  if(url.hostname==='site.api.espn.com')return Response.json(data.espn);
  if(url.pathname.endsWith('/events'))return Response.json(url.hostname==='gateway.polymarket.us'?data.polymarketUS:data.kalshi);
  if(url.hostname==='api.elections.kalshi.com'){
   const was=url.pathname.includes('-WAS/');
   if(was&&sample===2)return new Response(null,{status:503});
   return Response.json({orderbook_fp:{yes_dollars:[['0.40','3']],
    no_dollars:[[was?['0.50','0.52','0.54','0.56'][sample]:'0.48','4']] }});
  }
  return Response.json({marketData:{marketSlug,state:'MARKET_STATE_OPEN',
   transactTime:new Date(clock+Math.max(0,sample-1)*10000).toISOString(),
   bids:[{px:{currency:'USD',value:'0.44'},qty:'3'}],
   offers:[{px:{currency:'USD',value:['0.49','0.48','0.47','0.46'][sample]},qty:'5'}]
  }});
 };
 const series=await readNbaExchangeSeries(date,{sampleCount:4,fetchImpl,now:()=>clock+sample*10000,
  wait:async milliseconds=>{waits.push(milliseconds);sample++;}
 });
 assert.deepEqual(waits,[10000,10000,10000]);
 assert.equal(series.publicRequests,24);
 assert.deepEqual(series.askChanges.map(x=>[x.toSample,x.current.venue,x.current.team,x.current.pricePerPayoutDollar]),[
  [2,'Kalshi','WAS',.48],[3,'Polymarket US','MIA',.47],[4,'Polymarket US','MIA',.46]
 ]);
 assert.equal(series.samples[2].gamesWithTwoSidedDepth,0);
 assert.equal(series.ordersPlaced,0);
});

test('keeps the partial first sample and stops further reads on an upstream 429',async()=>{
 const fetchImpl=async raw=>{
  const url=new URL(raw);
  if(url.hostname==='site.api.espn.com')return Response.json(data.espn);
  if(url.pathname.endsWith('/events'))return Response.json(url.hostname==='gateway.polymarket.us'?data.polymarketUS:data.kalshi);
  return new Response(null,{status:429});
 };
 const result=await readNbaExchangeSeries(date,{sampleCount:3,fetchImpl,wait:async()=>assert.fail('rate limit retried')});
 assert.equal(result.rateLimited,true);
 assert.equal(result.samples.length,1);
 assert.equal(result.publicRequests,6);
 assert.equal(result.samples[0].games[0].bookAudit.polymarketUS.status,'RATE_LIMITED');
});
