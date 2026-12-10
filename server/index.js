import {createPlatform} from './platform.js';
import {assertProductionConfig} from './auth.js';
// In production the server refuses to start with an unsafe configuration (no KodeX staff list, no public URL).
try{assertProductionConfig();}catch(e){console.error(e.message);process.exit(1);}
const platform=createPlatform(process.env.DATA_DIR||'data');
const host=process.env.HOST||'0.0.0.0';
const server=platform.app.listen(Number(process.env.PORT||3012),host,()=>console.log('MotoBot disponível em http://'+host+':'+(process.env.PORT||3012)));
const timer=setInterval(()=>platform.tick().catch(e=>{try{console.error('Falha no agendador:',e.message);platform.masterStore.audit('system','scheduler_failed');}catch{}}),30000);
async function shutdown(){clearInterval(timer);server.close(async()=>{await platform.close();process.exit(0);});setTimeout(()=>process.exit(0),15000).unref();}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
