import path from 'node:path';
import {createPlatform} from './platform.js';
import {seedDrogariaNacional} from './retail-seed.js';

// Seed of the Drogaria Nacional demonstration from the command line (for whoever prefers "docker exec" to the master panel button).
// Uses the very same module as the panel route (server/retail-seed.js) against the configured data directory (DATA_DIR, as server/index.js does).
// Idempotent: an existing company is never overwritten, except with --reapply (audited). It creates no user, no customer, no product, no order.
//   node server/retail-seed-cli.js [--reapply]
// It never starts WhatsApp or the scheduler, and it never prints secrets (the activation code of the company is shown only in the master panel).

const USAGE='Uso: node server/retail-seed-cli.js [--reapply]';
const argv=process.argv.slice(2),unknown=argv.filter(arg=>arg!=='--reapply');

async function run(){
  if(unknown.length){console.error(`Opção desconhecida: ${String(unknown[0]).replace(/[^\x20-\x7E]/g,'?').slice(0,40)}. ${USAGE}`);return 1;}
  const dir=path.resolve(process.env.DATA_DIR||'data'),platform=createPlatform(dir,{noAutoStart:true});
  try{
    const result=seedDrogariaNacional({platform,actor:'system',reapply:argv.includes('--reapply')});
    console.log(`Diretório de dados: ${dir}`);
    console.log(result.message);
    console.log(`Empresa: ${result.company.name} (segmento ${result.company.segment}, plano "${result.company.plan}", situação ${result.company.status})`);
    console.log(`Página: ${result.url}`);
    console.log(`Publicada: ${result.published?'sim':'não'}`);
    console.log(`Indexação: ${result.noindex?'noindex,nofollow (oculta para buscadores)':'liberada para buscadores'}`);
    console.log(`Acesso da empresa: ${result.access?'bloqueado ('+result.access+')':'liberado'}`);
    console.log(`Painel da empresa: /w/${result.slug}/ (o primeiro acesso usa o código de ativação do Painel mestre; este comando não cria usuário)`);
    return 0;
  }catch(error){
    console.error('Não foi possível concluir: '+error.message);
    return 1;
  }finally{await platform.close();}
}

process.exitCode=await run();
