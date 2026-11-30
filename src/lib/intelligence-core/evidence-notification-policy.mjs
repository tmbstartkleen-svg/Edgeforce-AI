/** Fixed operational status messages only. No market or trade advice. */
const messages=Object.freeze({
 DISABLED:'Evidence monitoring is disabled.',
 DATABASE_UNAVAILABLE:'The evidence database is unavailable.',
 NO_STORED_RECEIPTS:'No evidence receipts have been stored.',
 STALE_RECEIPT:'Stored evidence needs a freshness review.',
 EMPTY_EXPORT_RECEIPT:'The latest stored export was empty.',
 NONEMPTY_EXPORT_REVIEW_REQUIRED:'Stored export evidence requires review.',
 RECEIPT_STORE_UNAVAILABLE_OR_INVALID:'The evidence receipt store could not be validated.',
 INVALID_CLOCK:'The evidence clock needs review.',
 INVALID_CAPTURE_TIME:'The evidence capture time needs review.'
});
export function evidenceNotification(status){
 if(typeof status!=='string'||!Object.hasOwn(messages,status))return null;
 return {title:'EdgeForce evidence status',body:messages[status],tag:'edgeforce-evidence-status',category:'OPERATIONAL_EVIDENCE_ONLY',backgroundDelivery:false,executionEligible:false};
}
