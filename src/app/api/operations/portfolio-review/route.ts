import {persistedWagerReviewGateway} from '@/lib/persistedWagerReview';
export const dynamic='force-dynamic';
export async function GET(request:Request){return persistedWagerReviewGateway(request,process.env.CRON_SECRET);}
