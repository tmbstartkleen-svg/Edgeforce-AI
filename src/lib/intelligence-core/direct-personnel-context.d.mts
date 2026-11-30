export function isPersonnelField(field:unknown):boolean;
export function directPersonnelBoundary<T>(row:{features?:Record<string,number>;provenance?:T[];player?:unknown;personnelScoped?:boolean}|null|undefined,options?:{kind?:string}):{features:Record<string,number>;provenance:T[];withheldRow:boolean;withheldFields:number;withheldProvenance:number;personnelSourceAuthenticated:false};
