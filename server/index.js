import {createPlatform} from './platform.js';
const platform=createPlatform(process.env.DATA_DIR||'data');
const host=process.env.HOST||'0.0.0.0';
const server=platform.app.listen(Number(process.env.PORT||3012),host,()=>console.log('MotoBot disponível em http://'+host+':'+(process.env.PORT||3012)));
const timer=setInterval(()=>platform.tick().catch(()=>platform.masterStore.audit('system','scheduler_failed')),30000);
async function shutdown(){clearInterval(timer);server.close(async()=>{await platform.close();process.exit(0);});setTimeout(()=>process.exit(0),15000).unref();}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
