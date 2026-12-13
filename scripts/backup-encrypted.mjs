#!/usr/bin/env node
// Encrypted backup of a whole data directory (M12): a consistent copy of every database (sqlite backup/VACUUM INTO, no need to stop the server) and of the
// media files, WITHOUT master.key, setup.key, the WhatsApp session or old backups, packed and encrypted with AES-256-GCM (key derived with scrypt from
// BACKUP_KEY_FILE or BACKUP_PASSPHRASE; keep it OUTSIDE the data volume and away from the backup itself).
//
//   BACKUP_PASSPHRASE=... node scripts/backup-encrypted.mjs --data <DATA_DIR> --out <FILE.mbk> [--force]
//
// Restore with scripts/backup-decrypt.mjs. A backup does not carry the master key: keep it (MOTOBOT_MASTER_KEY_FILE) safely and apart, or the encrypted
// secrets inside the databases (AI keys, Google tokens) cannot be read after a restore.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {backupDatabase} from '../server/sqlite-backup.js';
import {backupSecretFromEnv,sha256File,writeEncryptedPackage} from '../server/backup-crypto.js';
import {listStoreDirs} from '../server/master-key.js';

const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index>=0?args[index+1]:undefined;},flag=name=>args.includes(name);
const fail=(message,code=1)=>{console.error('ERRO: '+message);process.exit(code);};
const data=option('--data'),out=option('--out');
if(!data||!out||flag('--help'))fail('uso: BACKUP_PASSPHRASE=... node scripts/backup-encrypted.mjs --data <DATA_DIR> --out <ARQUIVO.mbk> [--force]',2);
if(!fs.existsSync(data)||!fs.statSync(data).isDirectory())fail(`a pasta de dados "${data}" não existe.`);
let secret;
try{secret=backupSecretFromEnv(process.env);}catch(error){fail(error.message,2);}
if(!secret)fail('defina BACKUP_PASSPHRASE (mín. 12 caracteres) ou BACKUP_KEY_FILE (arquivo fora do volume de dados). Nada foi gravado.',2);
const root=path.resolve(data),destination=path.resolve(out);
if(fs.existsSync(destination)&&!flag('--force'))fail(`"${destination}" já existe. Use --force para substituir.`);
const insideVolume=file=>{const relative=path.relative(root,path.resolve(file));return !relative.startsWith('..')&&!path.isAbsolute(relative);};
if(insideVolume(destination))console.warn('AVISO: o backup foi pedido dentro do volume de dados; um backup útil precisa ficar em outro disco/servidor.');
if(process.env.BACKUP_KEY_FILE&&insideVolume(process.env.BACKUP_KEY_FILE))console.warn('AVISO: BACKUP_KEY_FILE está dentro do volume de dados; guarde-o fora dele.');

const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-backup-'));
try{
  const entries=[];let databases=0,media=0,bytes=0,index=0;
  for(const store of listStoreDirs(root)){
    const database=path.join(store.dir,'motobot.sqlite');
    if(fs.existsSync(database)){
      const copy=path.join(scratch,`db-${index++}.sqlite`),source=new DatabaseSync(database);
      try{source.exec('PRAGMA busy_timeout=5000');await backupDatabase(source,copy);}finally{source.close();}
      entries.push({name:`${store.label}/motobot.sqlite`,file:copy});databases++;
    }
    const mediaDir=path.join(store.dir,'media');
    if(fs.existsSync(mediaDir))for(const entry of fs.readdirSync(mediaDir,{withFileTypes:true}))if(entry.isFile()){entries.push({name:`${store.label}/media/${entry.name}`,file:path.join(mediaDir,entry.name)});media++;}
  }
  if(!databases)fail('nenhum banco motobot.sqlite foi encontrado nessa pasta de dados. Nada foi gravado.');
  const manifest={version:1,kind:'motobot-data-backup',createdAt:new Date().toISOString(),entries:[]};
  for(const entry of entries){const size=fs.statSync(entry.file).size;bytes+=size;manifest.entries.push({name:entry.name,size,sha256:await sha256File(entry.file)});}
  entries.push({name:'MANIFEST.json',data:Buffer.from(JSON.stringify(manifest,null,2))});
  if(flag('--force'))fs.rmSync(destination,{force:true});
  await writeEncryptedPackage(destination,entries,secret);
  console.log(`Backup cifrado gravado em ${destination}: ${databases} banco(s), ${media} arquivo(s) de mídia, ${bytes} bytes antes da cifra. master.key, setup.key e a sessão do WhatsApp não foram incluídos.`);
}finally{fs.rmSync(scratch,{recursive:true,force:true});}