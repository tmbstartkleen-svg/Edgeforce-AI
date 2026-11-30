/** Same-game combined counting statistics. No independent resampling of components. */
import {finiteStat,selectHistoricalGames} from './recent-player-history.mjs';
const norm=x=>typeof x==='string'?x.toLowerCase().replace(/[^a-z0-9]/g,''):'';
const fields={points:['points','pts'],rebounds:['rebounds','reb','totalrebounds'],assists:['assists','ast'],steals:['steals','stl'],blocks:['blocks','blk']};
export const combinationKeys=Object.freeze(['pra','pointsrebounds','pointsassists','reboundsassists','stealsblocks']);
const defs={pra:['points','rebounds','assists'],pointsrebounds:['points','rebounds'],pointsassists:['points','assists'],reboundsassists:['rebounds','assists'],stealsblocks:['steals','blocks']};
const aliases={pra:['pra','praplayer','pointsreboundsassists','pointsreboundsandassists','ptsrebast','ptsrebastcombined','playerpointsreboundsassists'],pointsrebounds:['pr','pointsrebounds','pointsandrebounds','ptsreb','playerpointsrebounds'],pointsassists:['pa','pointsassists','pointsandassists','ptsast','playerpointsassists'],reboundsassists:['ra','reboundsassists','reboundsandassists','rebast','playerreboundsassists'],stealsblocks:['stocks','stealsblocks','stealsandblocks','blocksteals','blockssteals','stlblk','playerstealsblocks']};
export function canonicalCombination(stat){
 const k=norm(stat);
 return combinationKeys.find(c=>aliases[c].includes(k));
}
export function inferCombination(text){
 if(typeof text!=='string')return undefined;
 const s=text.toLowerCase();
 const explicit=canonicalCombination(s);if(explicit)return explicit;
 if(/\bpra\b/.test(s))return 'pra';
 // Match contiguous component expressions, not unrelated words elsewhere in a question.
 const sep=/\s*(?:,\s*(?:and\b)?|\+|&|\/|\band\b)\s*/.source;
 const p=/\b(?:points|pts)\b/.source,r=/\b(?:rebounds|reb)\b/.source,a=/\b(?:assists|ast)\b/.source,st=/\b(?:steals|stl)\b/.source,b=/\b(?:blocks|blk)\b/.source;
 const triple=[[p,r,a],[p,a,r],[r,p,a],[r,a,p],[a,p,r],[a,r,p]];
 if(triple.some(parts=>new RegExp(parts.join(sep)).test(s)))return 'pra';
 for(const [name,x,y] of [['pointsrebounds',p,r],['pointsassists',p,a],['reboundsassists',r,a],['stealsblocks',st,b]])if(new RegExp(x+sep+y+'|'+y+sep+x).test(s))return name;
 return undefined;
}
function valueFor(stats,names){
 if(!stats||typeof stats!=='object'||Array.isArray(stats))return undefined;
 const found=Object.entries(stats).filter(([k])=>names.includes(norm(k))).map(([,v])=>finiteStat(v));
 if(!found.length||found.some(v=>v===undefined)||new Set(found).size!==1)return undefined;
 return found[0];
}
export function combinedStatValue(stats,stat){
 const key=canonicalCombination(stat);
 if(!key)return undefined;
 const values=defs[key].map(k=>valueFor(stats,fields[k]));
 if(values.some(v=>v===undefined||v<0||!Number.isInteger(v)))return undefined;
 const total=values.reduce((s,v)=>s+v,0);
 // If a source also supplied a combination field, require agreement with the components.
 const reported=Object.entries(stats??{}).filter(([k])=>canonicalCombination(k)===key);
 if(reported.some(([,v])=>finiteStat(v)!==total))return undefined;
 return total;
}
export function playerStatValue(stats,stat){
 const combination=canonicalCombination(stat);
 if(combination)return combinedStatValue(stats,combination);
 const key=norm(stat);
 return key?valueFor(stats,Object.hasOwn(fields,key)?fields[key]:[key]):undefined;
}
export function addDerivedCombinations(stats){
 const result={...(stats??{})};
 // Remove standalone combo fields so incomplete or conflicting sums cannot be displayed as verified.
 for(const key of Object.keys(result))if(canonicalCombination(key))delete result[key];
 for(const key of combinationKeys){const v=combinedStatValue(stats,key);if(v!==undefined)result[key]=v;}
 return result;
}
export function describeCombinedHistory(games,stat,asOf=Date.now(),window=20){
 const key=canonicalCombination(stat);
 if(!key||!Number.isInteger(window)||window<3||window>250)return {status:'INVALID_COMBINATION',modelProbability:null,calibrated:false};
 const selected=selectHistoricalGames(games,asOf).slice(0,window);
 const components=defs[key];
 const complete=selected.filter(g=>combinedStatValue(g.stats,key)!==undefined);
 const vectors=complete.map(g=>components.map(c=>valueFor(g.stats,fields[c])));
 const n=vectors.length;
 if(n<3)return {status:'INSUFFICIENT_PAIRED_HISTORY',games:selected.length,pairedGames:n,modelProbability:null,calibrated:false};
 const means=components.map((_,i)=>vectors.reduce((s,v)=>s+v[i],0)/n);
 const covariance=components.map((_,i)=>components.map((_,j)=>vectors.reduce((s,v)=>s+(v[i]-means[i])*(v[j]-means[j]),0)/(n-1)));
 const variance=covariance.flat().reduce((s,v)=>s+v,0);
 return {status:'HISTORICAL_RESEARCH_ONLY',stat:key,components,games:selected.length,pairedGames:n,missingGames:selected.length-n,mean:means.reduce((s,v)=>s+v,0),sampleVariance:Math.max(0,variance),sampleStdDev:Math.sqrt(Math.max(0,variance)),covariance,modelProbability:null,calibrated:false};
}
