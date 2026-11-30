/** Direct context rows lack authenticated athlete/team/fixture mappings.
 * Quarantine personnel observations before fusion, including their provenance.
 * This is not a source authentication service.
 */
const normalize=x=>typeof x==='string'?x.toLowerCase().replace(/[^a-z0-9]/g,''):'';
const roots=['injury','injuries','starter','starting','goalie','quarterback','lineup','roster','usage','player','athlete','availability','role','minutes','bullpen','depthchart'];
export function isPersonnelField(field){
 const key=normalize(field);
 return roots.some(root=>key.startsWith(root));
}
export function directPersonnelBoundary(row,{kind}={}){
 const features=row?.features&&typeof row.features==='object'&&!Array.isArray(row.features)?row.features:{};
 const provenance=Array.isArray(row?.provenance)?row.provenance:[];
 const full=kind==='injuries'||Boolean(row?.player)||row?.personnelScoped===true;
 const safeFeatures={},safeProvenance=[];
 let withheldFields=0,withheldProvenance=0;
 for(const [key,value] of Object.entries(features)){
  if(full||isPersonnelField(key)){withheldFields++;continue;}
  if(typeof value==='number'&&Number.isFinite(value))safeFeatures[key]=value;
 }
 for(const item of provenance){
  if(full||isPersonnelField(item?.field)){withheldProvenance++;continue;}
  if(item&&typeof item.field==='string'&&item.field.trim())safeProvenance.push(item);
 }
 return {features:safeFeatures,provenance:safeProvenance,withheldRow:full||withheldFields>0||withheldProvenance>0,withheldFields,withheldProvenance,personnelSourceAuthenticated:false};
}
