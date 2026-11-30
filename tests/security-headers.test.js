import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import test from 'node:test';
import {createSecurityHeaders} from '../server/security-headers.js';

test('production CSP upgrades insecure requests only behind HTTPS',async t=>{
  const app=express();
  app.set('trust proxy',1);
  app.use(createSecurityHeaders(true));
  app.get('/',(_,res)=>res.send('ok'));

  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));

  const url=`http://127.0.0.1:${server.address().port}/`;
  const httpResponse=await fetch(url);
  assert.doesNotMatch(httpResponse.headers.get('content-security-policy'),/upgrade-insecure-requests/);

  const httpsResponse=await fetch(url,{headers:{'x-forwarded-proto':'https'}});
  assert.match(httpsResponse.headers.get('content-security-policy'),/upgrade-insecure-requests/);
});
