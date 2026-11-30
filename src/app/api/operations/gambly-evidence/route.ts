import {db} from '@/lib/db';
import {readGamblyDashboardStatus} from '@/lib/intelligence-core/gambly-dashboard-status.mjs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff'};
export async function GET(request:Request){
 const secret=process.env.CRON_SECRET;
 if(!secret||secret.length<24)return Response.json({ok:false,error:'NOT_CONFIGURED'},{status:503,headers});
 if(request.headers.get('authorization')!=='Bearer '+secret)return Response.json({ok:false,error:'UNAUTHORIZED'},{status:401,headers});
 const enabled=process.env.GAMBLY_RECEIPT_DASHBOARD_ENABLED==='true';
 if(!enabled)return Response.json(await readGamblyDashboardStatus({enabled:false}),{headers});
 try{
  const sql=db();
  const client=sql?{async query(statement:string,params:unknown[]){
   // Only the bounded receipt-chain SELECT is allowed through this adapter.
   if(statement!=='SELECT sequence, previous_hash, receipt_hash, captured_at::text AS captured_at, payload FROM edgeforce_gambly_export_receipts ORDER BY sequence ASC LIMIT 1001'||params.length!==0)throw Error('READ_ONLY_QUERY_REQUIRED');
   const rows=await sql.unsafe(statement);
   return {rows:Array.from(rows),rowCount:rows.length};
  }}:null;
  return Response.json(await readGamblyDashboardStatus({enabled,client}),{headers});
 }catch{return Response.json(await readGamblyDashboardStatus({enabled,client:null}),{headers});}
}
