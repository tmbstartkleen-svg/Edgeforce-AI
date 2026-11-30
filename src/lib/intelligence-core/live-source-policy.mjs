/** Only an explicitly enabled non-production environment may show synthetic data. */
export function demoFallbackAllowed(env={}){
 return env.DEPLOYMENT_ENV!=='production'&&env.VERCEL_ENV!=='production'&&env.NODE_ENV!=='production'&&env.ALLOW_DEMO_DATA==='true';
}
export function sourceAvailability({source,marketCount,referenceCount,pulseUsable}={}){
 const normalized=(source==='live'||source==='stored')&&Number.isSafeInteger(marketCount)&&marketCount>0;
 const reference=(Number.isSafeInteger(referenceCount)&&referenceCount>0)||pulseUsable===true;
 return {normalizedMarketsAvailable:normalized,observationsAvailable:reference,observationOnly:!normalized&&reference,sourceStatus:normalized?'NORMALIZED_MARKETS':reference?'REFERENCE_ONLY':source==='demo'?'SYNTHETIC_ONLY':'UNAVAILABLE',calibrationCertified:false,executionEligible:false};
}
