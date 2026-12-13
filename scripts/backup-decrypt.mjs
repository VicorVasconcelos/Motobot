#!/usr/bin/env node
// Restores (decrypts and extracts) a package made by scripts/backup-encrypted.mjs or downloaded from the master panel (M12).
//
//   BACKUP_PASSPHRASE=... node scripts/backup-decrypt.mjs --in <FILE.mbk> --out <NEW_FOLDER>
//
// The package is verified completely (AES-256-GCM tag) before anything is extracted; a wrong secret, an altered file or an unknown format extracts nothing.
// The destination folder must not exist or must be empty. Nothing is ever overwritten.
import fs from 'node:fs';
import path from 'node:path';
import {backupSecretFromEnv,readEncryptedPackage} from '../server/backup-crypto.js';

const args=process.argv.slice(2),option=name=>{const index=args.indexOf(name);return index>=0?args[index+1]:undefined;};
const fail=(message,code=1)=>{console.error('ERRO: '+message);process.exit(code);};
const source=option('--in'),out=option('--out');
if(!source||!out||args.includes('--help'))fail('uso: BACKUP_PASSPHRASE=... node scripts/backup-decrypt.mjs --in <ARQUIVO.mbk> --out <PASTA_NOVA>',2);
if(!fs.existsSync(source)||!fs.statSync(source).isFile())fail(`o arquivo "${source}" não existe.`);
let secret;
try{secret=backupSecretFromEnv(process.env);}catch(error){fail(error.message,2);}
if(!secret)fail('defina BACKUP_PASSPHRASE ou BACKUP_KEY_FILE com o mesmo segredo usado no backup.',2);
const target=path.resolve(out);
if(fs.existsSync(target)&&(!fs.statSync(target).isDirectory()||fs.readdirSync(target).length>0))fail(`"${target}" já existe e não está vazia. Escolha uma pasta nova.`);
try{
  const names=await readEncryptedPackage(source,target,secret);
  console.log(`Backup restaurado em ${target}: ${names.length} arquivo(s). Confira MANIFEST.json.`);
}catch(error){fail(error.message);}