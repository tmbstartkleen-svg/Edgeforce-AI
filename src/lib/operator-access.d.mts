export const operatorHeaders:Readonly<Record<string,string>>;
export function operatorAccess(request:Request,secret:unknown):Response|null;
export function operatorJson(value:unknown,status?:number):Response;
export function parseAlertId(value:unknown):string|null;
