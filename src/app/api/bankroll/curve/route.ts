import {db} from '@/lib/db';

import {operatorAccess,operatorJson} from '@/lib/operator-access.mjs';
export const dynamic='force-dynamic';
export async function GET(request:Request){
 const denied=operatorAccess(request,process.env.CRON_SECRET);if(denied)return denied;
 try{
 const sql=db();
 if(!sql)return operatorJson({ok:false,error:'DATABASE_UNAVAILABLE'},503);
 const points=await sql`
  select ps.generated_at as "at",
   coalesce(ba.current_bankroll,ba.starting_bankroll) as bankroll,
   ps.total_stake as "totalStake",
   ps.expected_profit as "expectedProfit",
   ps.drawdown_pct as "drawdownPct"
  from portfolio_snapshots ps
  left join bankroll_accounts ba on ba.id=ps.bankroll_account_id
  order by ps.generated_at asc
  limit 500
 `;
 return operatorJson({source:'database',points});
 }catch{return operatorJson({ok:false,error:'OPERATOR_DATA_UNAVAILABLE'},503);}
}
