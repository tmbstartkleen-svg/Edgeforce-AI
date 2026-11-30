import {createHash,timingSafeEqual} from 'node:crypto';
export const operatorHeaders=Object.freeze({'Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff','Vary':'Authorization'});
export function operatorAccess(request,secret){
 if(typeof secret!=='string'||secret.length<24||secret.length>4096||/\s/.test(secret))return Response.json({ok:false,error:'OPERATOR_AUTH_NOT_CONFIGURED'},{status:503,headers:operatorHeaders});
 const value=request.headers.get('authorization');
 if(typeof value!=='string'||value.length>4103||!value.startsWith('Bearer '))return Response.json({ok:false,error:'UNAUTHORIZED'},{status:401,headers:operatorHeaders});
 const digest=v=>createHash('sha256').update(v,'utf8').digest();
 if(!timingSafeEqual(digest(value),digest('Bearer '+secret)))return Response.json({ok:false,error:'UNAUTHORIZED'},{status:401,headers:operatorHeaders});
 return null;
}
export const operatorJson=(value,status=200)=>Response.json(value,{status,headers:operatorHeaders});
export function parseAlertId(value){
 return typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value)&&BigInt(value)<=BigInt('9223372036854775807')?value:null;
}
