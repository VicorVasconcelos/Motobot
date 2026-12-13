import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';

// Where the master key of a database comes from (M12). The key encrypts the secrets kept in the databases (AI keys, Google tokens, consent links).
//   default (no variable)            master.key inside the data directory of the database, created on first use: the behavior that always existed.
//   MOTOBOT_MASTER_KEY_FILE=<file>   one key, 32 raw bytes or base64/hex text, in a path OUTSIDE the data volume (used by every database).
//   MOTOBOT_MASTER_KEY_FILE=<folder> one key file per database, <folder>/<name>.key (platform, legacy, <company id>); created for a new database.
//   MOTOBOT_MASTER_KEY=<base64>      one key, 32 bytes in base64 (used by every database).
// The file variable wins over the base64 one, and both win over master.key of the volume. If the volume still holds a master.key with DIFFERENT content, the
// server refuses to start: using another key would make everything already encrypted unreadable. The key is never written to any message.
const KEY_BYTES=32;
const clean=value=>String(value??'').trim();

function parseKeyText(text,label){
  const value=clean(text);
  if(/^[0-9a-fA-F]{64}$/.test(value))return Buffer.from(value,'hex');
  if(/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)){
    const key=Buffer.from(value,'base64');
    if(key.length===KEY_BYTES)return key;
  }
  throw Error(`${label} inválida: precisa ter exatamente ${KEY_BYTES} bytes (em base64 ou hexadecimal).`);
}
function readKeyFile(file,label){
  let raw;
  try{raw=fs.readFileSync(file);}catch{throw Error(`${label}: não foi possível ler o arquivo de chave "${file}". Confira o caminho e a permissão.`);}
  return raw.length===KEY_BYTES?raw:parseKeyText(raw.toString('utf8'),`${label} (arquivo "${file}")`);
}
const insideDirectory=(parent,child)=>{const relative=path.relative(path.resolve(parent),path.resolve(child));return !!relative&&!relative.startsWith('..')&&!path.isAbsolute(relative);};
const warned=new Set();

export function resolveMasterKey(dir,{env=process.env,keyName=path.basename(dir)}={}){
  const fileVar=clean(env?.MOTOBOT_MASTER_KEY_FILE),textVar=clean(env?.MOTOBOT_MASTER_KEY),volumeFile=path.join(dir,'master.key');
  if(!fileVar&&!textVar){
    if(!fs.existsSync(volumeFile))fs.writeFileSync(volumeFile,randomBytes(KEY_BYTES),{mode:0o600,flag:'wx'});
    return fs.readFileSync(volumeFile);
  }
  let key,label,where='';
  if(fileVar){
    label='MOTOBOT_MASTER_KEY_FILE';
    if(!fs.existsSync(fileVar))throw Error(`MOTOBOT_MASTER_KEY_FILE aponta para "${fileVar}", que não existe. Crie o arquivo (ou a pasta) fora do volume de dados antes de iniciar.`);
    if(fs.statSync(fileVar).isDirectory()){
      if(!/^[A-Za-z0-9_-]{1,80}$/.test(keyName))throw Error('MOTOBOT_MASTER_KEY_FILE: nome de banco inválido para a chave.');
      where=path.join(fileVar,`${keyName}.key`);
      if(fs.existsSync(where))key=readKeyFile(where,label);
      else{
        if(fs.existsSync(volumeFile))throw Error(`MOTOBOT_MASTER_KEY_FILE é uma pasta, mas ainda não há "${keyName}.key" nela e este banco já tem um master.key no volume de dados ("${dir}"). Copie a chave existente antes: rode scripts/migrate-master-key.mjs (--write) e reinicie. Nada foi alterado.`);
        key=randomBytes(KEY_BYTES);fs.writeFileSync(where,key,{mode:0o600,flag:'wx'});
      }
    }else{where=fileVar;key=readKeyFile(fileVar,label);}
    if(where&&insideDirectory(dir,where)&&!warned.has(where)){warned.add(where);console.warn(`AVISO: a chave mestre "${where}" está dentro do volume de dados; o objetivo de MOTOBOT_MASTER_KEY_FILE é guardá-la FORA dele.`);}
  }else{label='MOTOBOT_MASTER_KEY';key=parseKeyText(textVar,label);}
  if(fs.existsSync(volumeFile)&&!fs.readFileSync(volumeFile).equals(key))
    throw Error(`${label} está definida, mas o banco em "${dir}" já tem um master.key diferente no volume de dados. Iniciar com outra chave tornaria ilegíveis os segredos cifrados (chaves de IA, tokens do Google). Use a chave original (copie-a com scripts/migrate-master-key.mjs --write) ou remova a variável. Nada foi alterado.`);
  return key;
}

// The databases of a data directory and where each keeps its master.key: legacy (the directory itself), platform and one per company.
export function listStoreDirs(dataDir){
  const root=path.resolve(dataDir),stores=[{name:'legacy',dir:root,label:'legacy'},{name:'platform',dir:path.join(root,'platform'),label:'platform'}],tenants=path.join(root,'tenants');
  if(fs.existsSync(tenants))for(const entry of fs.readdirSync(tenants,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)))if(entry.isDirectory()&&/^[A-Za-z0-9_-]{1,80}$/.test(entry.name))stores.push({name:entry.name,dir:path.join(tenants,entry.name),label:'tenants/'+entry.name});
  return stores.filter(store=>fs.existsSync(store.dir));
}