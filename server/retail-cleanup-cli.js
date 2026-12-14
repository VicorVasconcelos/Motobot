import path from 'node:path';
import {createPlatform} from './platform.js';
import {planRetailWorkshopDemoCleanup,cleanupRetailWorkshopDemo} from './retail-cleanup.js';

const args=process.argv.slice(2),apply=args.includes('--apply'),unknown=args.filter(x=>x!=='--apply');
async function main(){
 if(unknown.length){console.error('Uso: node server/retail-cleanup-cli.js [--apply]');return 2;}
 const dir=path.resolve(process.env.DATA_DIR||'data'),platform=createPlatform(dir,{noAutoStart:true});
 try{const company=platform.masterStore.one('SELECT id,slug,segment FROM workshops WHERE slug=?','drogaria-nacional');if(!company)throw Error('Drogaria Nacional não encontrada.');const store=platform.getRuntime(company.id).store,plan=planRetailWorkshopDemoCleanup(store,company);console.log('Prévia da limpeza de dados de demonstração da oficina:');for(const key of ['customers','vehicles','appointments','quotes','orders','conversations','messages','media','jobs','reservations','parts','services','resources'])console.log(`${key}: ${plan[key]}`);for(const item of plan.customersToRemove)console.log(`cliente demo ${item.id} · ${item.name} · ${item.phone}`);for(const item of plan.servicesToRemove)console.log(`serviço padrão sem dado real vinculado ${item.id} · ${item.name}`);for(const item of plan.resourcesToRemove)console.log(`recurso padrão sem vínculo ${item.id} · ${item.name}`);console.log('Usuários e dados reais: 0 alterações previstas.');if(!apply){console.log('Nenhum dado foi alterado. Revise os registros e execute novamente com --apply para aplicar.');return 0;}const done=cleanupRetailWorkshopDemo(store,company);console.log(`Limpeza aplicada e auditada. Registros removidos: ${JSON.stringify(Object.fromEntries(Object.entries(done).filter(([k])=>!['customersIds','customersToRemove','servicesToRemove','resourcesToRemove'].includes(k))))}.`);return 0;}
 catch(e){console.error('Limpeza não aplicada: '+e.message);return 1;}finally{await platform.close();}
}
process.exitCode=await main();
