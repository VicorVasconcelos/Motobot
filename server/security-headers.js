import helmet from 'helmet';

function headersForProductionRequest(isSecure){
  return helmet({contentSecurityPolicy:{directives:{
    defaultSrc:["'self'"],
    scriptSrc:["'self'"],
    styleSrc:["'self'","'unsafe-inline'"],
    imgSrc:["'self'",'data:','https://fledxgbvurhugaswpxgu.supabase.co'],
    fontSrc:["'self'"],
    connectSrc:["'self'"],
    objectSrc:["'none'"],
    frameAncestors:["'none'"],
    upgradeInsecureRequests:isSecure?[]:null
  }}});
}

export function createSecurityHeaders(isProduction=process.env.NODE_ENV==='production'){
  const httpHeaders=headersForProductionRequest(false);
  if(!isProduction)return httpHeaders;
  const httpsHeaders=headersForProductionRequest(true);
  return (req,res,next)=>(req.secure?httpsHeaders:httpHeaders)(req,res,next);
}
