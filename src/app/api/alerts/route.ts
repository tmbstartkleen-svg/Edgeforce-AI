import {db} from '@/lib/db';

import {operatorAccess,operatorJson} from '@/lib/operator-access.mjs';
export const dynamic='force-dynamic';
export async function GET(request:Request){
 const denied=operatorAccess(request,process.env.CRON_SECRET);if(denied)return denied;
 try{
 const sql=db();
 if(!sql)return operatorJson({ok:false,error:'DATABASE_UNAVAILABLE'},503);
 const alerts=await sql`
  select id,alert_type as type,severity,market_id as "marketId",message,created_at as "createdAt",resolved_at as "resolvedAt"
  from alerts where resolved_at is null order by created_at desc limit 100
 `;
 return operatorJson({source:'database',alerts});
 }catch{return operatorJson({ok:false,error:'OPERATOR_DATA_UNAVAILABLE'},503);}
}
