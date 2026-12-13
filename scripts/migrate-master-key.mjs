#!/usr/bin/env node
// Copies the master keys of a data directory to a place OUTSIDE the data volume (M12).
//
//   node scripts/migrate-master-key.mjs --data <DATA_DIR>                      read-only report (default): nothing is written
//   node scripts/migrate-master-key.mjs --data <DATA_DIR> --write --out <DIR>  writes <DIR>/<name>.key for each database (platform, legacy, <company id>)
//
// It NEVER deletes the key of the volume: after the server runs with MOTOBOT_MASTER_KEY_FILE=<DIR> and everything works, remove the old master.key
// files by hand. It never prints key material (only a short fingerprint). Do not run it against real data without a backup of the volume.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {listStoreDirs} from '../server/master-key.js';

const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index>=0?args[index+1]:undefined;},flag=name=>args.includes(name);
const fail=message=>{console.error('ERRO: '+message);process.exit(1);};
const data=option('--data'),write=flag('--write'),out=option('--out');
if(!data||flag('--help'))fail('uso: node scripts/migrate-master-key.mjs --data <DATA_DIR> [--write --out <PASTA_FORA_DO_VOLUME>]');
if(!fs.existsSync(data)||!fs.statSync(data).isDirectory())fail(`a pasta de dados "${data}" não existe.`);
const root=path.resolve(data),fingerprint=key=>createHash('sha256').update(key).digest('hex').slice(0,10);

const found=listStoreDirs(root).map(store=>{
  const file=path.join(store.dir,'master.key'),present=fs.existsSync(file),key=present?fs.readFileSync(file):null;
  return {...store,file,present,key,valid:!!key&&key.length===32};
});
console.log(`Pasta de dados: ${root}`);
console.log('Banco'.padEnd(40)+'master.key no volume'.padEnd(24)+'impressão digital');
for(const item of found)console.log(item.label.padEnd(40)+(item.present?(item.valid?'sim':'INVÁLIDA (tamanho)'):'não').padEnd(24)+(item.valid?fingerprint(item.key):'-'));
const distinct=new Set(found.filter(item=>item.valid).map(item=>item.key.toString('hex')));
console.log(`\n${found.filter(item=>item.valid).length} chave(s) no volume, ${distinct.size} diferente(s). Cada banco usa a sua própria chave.`);
if(found.some(item=>item.present&&!item.valid))fail('há master.key com tamanho inválido (esperado: 32 bytes). Nada foi gravado.');

if(!write){
  console.log('\nModo somente leitura: nada foi gravado. Para copiar as chaves para fora do volume: --write --out <PASTA>.');
  process.exit(0);
}
if(!out)fail('--write exige --out <PASTA> (um caminho fora do volume de dados).');
const target=path.resolve(out),relative=path.relative(root,target);
if(target===root||(!relative.startsWith('..')&&!path.isAbsolute(relative)))fail('a pasta de destino precisa ficar fora do volume de dados. Nada foi gravado.');
const pending=found.filter(item=>item.valid);
if(!pending.length)fail('não há master.key para copiar. Nada foi gravado.');
// Check every destination before writing any: a conflict leaves everything as it was.
for(const item of pending){
  const destination=path.join(target,`${item.name}.key`);
  if(fs.existsSync(destination)&&!fs.readFileSync(destination).equals(item.key))fail(`já existe "${destination}" com conteúdo diferente da chave do volume. Nada foi gravado; confira antes de continuar.`);
}
fs.mkdirSync(target,{recursive:true,mode:0o700});
let created=0,same=0;
for(const item of pending){
  const destination=path.join(target,`${item.name}.key`);
  if(fs.existsSync(destination)){same++;continue;}
  const partial=`${destination}.${randomBytes(4).toString('hex')}.partial`;
  fs.writeFileSync(partial,item.key,{mode:0o600,flag:'wx'});fs.renameSync(partial,destination);created++;
}
console.log(`\nGravadas ${created} chave(s) em ${target} (${same} já existia(m) igual). As chaves do volume NÃO foram apagadas.`);
console.log('Próximos passos: defina MOTOBOT_MASTER_KEY_FILE='+target+', reinicie, confira o funcionamento e só então apague os master.key do volume, manualmente.');