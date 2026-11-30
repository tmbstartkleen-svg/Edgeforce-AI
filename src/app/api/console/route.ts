import {getConsoleSnapshot} from '@/lib/consoleData';
import {operatorAccess,operatorJson} from '@/lib/operator-access.mjs';
export const dynamic='force-dynamic';
export async function GET(request:Request){
 const denied=operatorAccess(request,process.env.CRON_SECRET);if(denied)return denied;
 try{
 return operatorJson(await getConsoleSnapshot());
 }catch{return operatorJson({ok:false,error:'OPERATOR_DATA_UNAVAILABLE'},503);}
}
