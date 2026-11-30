import {db} from '@/lib/db';
import {operatorAccess,operatorJson,parseAlertId} from '@/lib/operator-access.mjs';
export const dynamic='force-dynamic';
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
 const denied=operatorAccess(request,process.env.CRON_SECRET);if(denied)return denied;
 const {id}=await params;
 const alertId=parseAlertId(id);
 if(!alertId)return operatorJson({ok:false,error:'INVALID_ALERT_ID'},400);
 try{
  const sql=db();
  if(!sql)return operatorJson({ok:false,error:'DATABASE_UNAVAILABLE'},503);
  const rows=await sql`update alerts set resolved_at=now() where id=${alertId}::bigint and resolved_at is null returning id,resolved_at as "resolvedAt"`;
  return rows.length?operatorJson({ok:true,alert:rows[0]}):operatorJson({ok:false,error:'ALERT_NOT_FOUND_OR_ALREADY_RESOLVED'},404);
 }catch{return operatorJson({ok:false,error:'ALERT_ACK_UNAVAILABLE'},503);}
}
