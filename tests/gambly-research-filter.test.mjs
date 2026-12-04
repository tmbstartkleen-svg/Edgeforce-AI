import test from 'node:test';
import assert from 'node:assert/strict';
import {filterGamblyResearch} from '../scripts/filter-gambly-research.mjs';

const row={
 record_type:'user_supplied_quote_reference',local_id:'reference',subject:'Player A',
 market_display:'Points',side:'Over',line:18.5,venue_display_or_logo_inference:'DraftKings',
 american_odds:-110,independent_probability:0.8,quoted_at:'2026-12-03T20:00:00Z'
};

test('Gambly archive retains deduplicated research only for exact roster names and venues',()=>{
 const result=filterGamblyResearch({records:[row,{...row,local_id:'duplicate'},
  {...row,venue_display_or_logo_inference:'Polymarket logo'},
  {...row,venue_display_or_logo_inference:'Polymarket US'},
  {...row,venue_display_or_logo_inference:'Kalshi'},
  {...row,venue_display_or_logo_inference:'FanDuel'},
  {...row,subject:'Player AB'},
  {...row,venue_display_or_logo_inference:'Novig logo'}]},['  Player A  ']);
 assert.deepEqual(result.references.map(r=>r.venue),['DraftKings','Polymarket US','Kalshi','FanDuel']);
 assert.equal(result.references[0].recordId,'reference');
 assert.equal(result.liveQuoteEligible,false);
 assert.equal(result.modelInputEligible,false);
 for(const ref of result.references){
  assert.equal('american_odds' in ref,false);
  assert.equal('independent_probability' in ref,false);
 }
 assert.throws(()=>filterGamblyResearch({records:[row]},[]),/exact roster names/);
});
