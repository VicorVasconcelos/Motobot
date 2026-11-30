import {createPlatform} from './platform.js';
const platform=createPlatform(process.env.DATA_DIR||'data');
const server=platform.app.listen(Number(process.env.PORT||3012),'0.0.0.0',()=>console.log('MotoBot disponível na porta '+(process.env.PORT||3012)));
const timer=setInterval(()=>platform.tick().catch(()=>platform.masterStore.audit('system','scheduler_failed')),30000);
async function shutdown(){clearInterval(timer);server.close(async()=>{await platform.close();process.exit(0);});setTimeout(()=>process.exit(0),15000).unref();}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
