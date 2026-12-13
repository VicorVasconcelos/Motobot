import {createCipheriv,createDecipheriv,createHash,randomBytes,scryptSync} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Encrypted backup package (M12), format version 1.
//   header (authenticated as AAD)  "MBKP" | version=1 | kdf=1 (scrypt) | log2(N) | r | p | salt(16) | iv(12)
//   body                           AES-256-GCM of a container: "MBC1" then, per file, name length (u16), name (UTF-8), size (u64), bytes; a zero length ends it
//   tail                           the 16-byte GCM tag
// The key is derived with scrypt from a passphrase (BACKUP_PASSPHRASE) or from the content of BACKUP_KEY_FILE, a file kept OUTSIDE the data volume.
// Nothing is released before the tag is verified: restoring decrypts to a temporary file first, then extracts.
const MAGIC=Buffer.from('MBKP','latin1'),CONTAINER_MAGIC=Buffer.from('MBC1','latin1'),VERSION=1,KDF_SCRYPT=1;
const SALT_BYTES=16,IV_BYTES=12,TAG_BYTES=16,HEADER_BYTES=4+1+1+1+1+1+SALT_BYTES+IV_BYTES;
const DEFAULT_LOG_N=15,DEFAULT_R=8,DEFAULT_P=1,MIN_SECRET=12,MAX_NAME=400;
const INVALID_FILE='Arquivo de backup inválido, incompleto ou alterado, ou frase errada. Nada foi restaurado.';

export function assertSecret(secret,label='A frase de backup (BACKUP_PASSPHRASE)'){
  if(typeof secret!=='string'||secret.trim().length<MIN_SECRET)throw Error(`${label} precisa ter pelo menos ${MIN_SECRET} caracteres.`);
  return secret;
}
// BACKUP_KEY_FILE (a file outside the volume) wins over BACKUP_PASSPHRASE. No value at all means "no encrypted backup configured" (null).
export function backupSecretFromEnv(env=process.env){
  const file=String(env?.BACKUP_KEY_FILE??'').trim();
  if(file){
    let text;
    try{text=fs.readFileSync(file,'utf8').trim();}catch{throw Error('BACKUP_KEY_FILE aponta para um arquivo que não existe ou não pode ser lido.');}
    return assertSecret(text,'O conteúdo de BACKUP_KEY_FILE');
  }
  const pass=String(env?.BACKUP_PASSPHRASE??'');
  if(!pass)return null;
  return assertSecret(pass);
}

const deriveKey=(secret,salt,logN,r,p)=>scryptSync(secret.normalize('NFKC'),salt,32,{N:2**logN,r,p,maxmem:256*1024*1024});
function packageName(name){
  const value=String(name??'');
  if(!value||value.length>MAX_NAME||/^[\\/]|\\|:|\0|(^|\/)\.\.?(\/|$)|\/\/|\/$/.test(value))throw Error('Nome de arquivo inválido no pacote de backup.');
  return value;
}
const sha256File=file=>new Promise((resolve,reject)=>{const hash=createHash('sha256');fs.createReadStream(file).on('data',chunk=>hash.update(chunk)).on('error',reject).on('end',()=>resolve(hash.digest('hex')));});
export {sha256File};

async function* containerChunks(entries){
  yield CONTAINER_MAGIC;
  for(const entry of entries){
    const name=Buffer.from(packageName(entry.name),'utf8'),size=entry.data?entry.data.length:fs.statSync(entry.file).size,head=Buffer.alloc(2+name.length+8);
    head.writeUInt16BE(name.length,0);name.copy(head,2);head.writeBigUInt64BE(BigInt(size),2+name.length);yield head;
    if(entry.data){yield entry.data;continue;}
    let sent=0;
    for await(const chunk of fs.createReadStream(entry.file)){sent+=chunk.length;yield chunk;}
    if(sent!==size)throw Error('Um arquivo mudou durante o backup. Repita a operação.');
  }
  yield Buffer.alloc(2);
}

// entries: [{name,file}] or [{name,data}]. The package is written to a temporary file and renamed, so a failure leaves nothing behind.
export async function writeEncryptedPackage(destination,entries,secret){
  assertSecret(secret);
  const names=new Set();for(const entry of entries){packageName(entry.name);if(names.has(entry.name))throw Error('Nome de arquivo repetido no pacote de backup.');names.add(entry.name);}
  const salt=randomBytes(SALT_BYTES),iv=randomBytes(IV_BYTES),header=Buffer.concat([MAGIC,Buffer.from([VERSION,KDF_SCRYPT,DEFAULT_LOG_N,DEFAULT_R,DEFAULT_P]),salt,iv]);
  const cipher=createCipheriv('aes-256-gcm',deriveKey(secret,salt,DEFAULT_LOG_N,DEFAULT_R,DEFAULT_P),iv);cipher.setAAD(header);
  const partial=`${destination}.${randomBytes(4).toString('hex')}.partial`;let handle;
  try{
    fs.mkdirSync(path.dirname(path.resolve(destination)),{recursive:true,mode:0o700});
    handle=await fs.promises.open(partial,'wx',0o600);
    await handle.write(header);
    for await(const chunk of containerChunks(entries)){const encrypted=cipher.update(chunk);if(encrypted.length)await handle.write(encrypted);}
    const last=cipher.final();if(last.length)await handle.write(last);
    await handle.write(cipher.getAuthTag());await handle.close();handle=null;
    fs.renameSync(partial,destination);
  }catch(error){
    if(handle)await handle.close().catch(()=>{});
    fs.rmSync(partial,{force:true});throw error;
  }
}

async function readExactly(handle,position,length){
  const buffer=Buffer.alloc(length);let done=0;
  while(done<length){const {bytesRead}=await handle.read(buffer,done,length-done,position+done);if(!bytesRead)throw Error(INVALID_FILE);done+=bytesRead;}
  return buffer;
}

// Decrypts and verifies the whole package first (to a temporary file inside `outDir`), and only then extracts; returns the names of the files.
export async function readEncryptedPackage(source,outDir,secret){
  assertSecret(secret);
  const size=fs.statSync(source).size;
  if(size<HEADER_BYTES+TAG_BYTES)throw Error(INVALID_FILE);
  const input=await fs.promises.open(source,'r'),target=path.resolve(outDir),createdDir=!fs.existsSync(target),temporary=path.join(target,`.restore-${randomBytes(4).toString('hex')}.partial`);
  let plain=null;
  try{
    const header=await readExactly(input,0,HEADER_BYTES),tag=await readExactly(input,size-TAG_BYTES,TAG_BYTES);
    const [logN,r,p]=[header[6],header[7],header[8]];
    if(!header.subarray(0,4).equals(MAGIC)||header[4]!==VERSION||header[5]!==KDF_SCRYPT||logN<14||logN>20||r!==8||p<1||p>4)throw Error(INVALID_FILE);
    const decipher=createDecipheriv('aes-256-gcm',deriveKey(secret,header.subarray(9,9+SALT_BYTES),logN,r,p),header.subarray(9+SALT_BYTES,HEADER_BYTES));decipher.setAAD(header);decipher.setAuthTag(tag);
    fs.mkdirSync(target,{recursive:true,mode:0o700});
    plain=await fs.promises.open(temporary,'wx',0o600);
    const end=size-TAG_BYTES;let position=HEADER_BYTES;
    while(position<end){const chunk=await readExactly(input,position,Math.min(1<<20,end-position));position+=chunk.length;const clear=decipher.update(chunk);if(clear.length)await plain.write(clear);}
    try{const last=decipher.final();if(last.length)await plain.write(last);}catch{throw Error(INVALID_FILE);}
    await plain.close();plain=null;
    return await extractContainer(temporary,target);
  }catch(error){
    if(plain)await plain.close().catch(()=>{});
    if(createdDir){fs.rmSync(target,{recursive:true,force:true});}
    throw error;
  }finally{
    await input.close().catch(()=>{});
    fs.rmSync(temporary,{force:true});
  }
}

async function extractContainer(file,outDir){
  const handle=await fs.promises.open(file,'r'),size=fs.statSync(file).size,names=[],written=[];
  try{
    if(size<4||!(await readExactly(handle,0,4)).equals(CONTAINER_MAGIC))throw Error(INVALID_FILE);
    let position=4;
    for(;;){
      const length=(await readExactly(handle,position,2)).readUInt16BE(0);position+=2;
      if(length===0)break;
      const name=packageName((await readExactly(handle,position,length)).toString('utf8'));position+=length;
      const bytes=Number((await readExactly(handle,position,8)).readBigUInt64BE(0));position+=8;
      if(position+bytes>size)throw Error(INVALID_FILE);
      const destination=path.resolve(outDir,...name.split('/'));
      if(!destination.startsWith(path.resolve(outDir)+path.sep))throw Error('Nome de arquivo inválido no pacote de backup.');
      fs.mkdirSync(path.dirname(destination),{recursive:true,mode:0o700});
      const output=await fs.promises.open(destination,'wx',0o600);written.push(destination);
      try{let left=bytes;while(left>0){const chunk=await readExactly(handle,position,Math.min(1<<20,left));await output.write(chunk);position+=chunk.length;left-=chunk.length;}}finally{await output.close();}
      names.push(name);
    }
    if(position!==size)throw Error(INVALID_FILE);
    return names;
  }catch(error){
    for(const item of written)fs.rmSync(item,{force:true});
    throw error;
  }finally{await handle.close().catch(()=>{});}
}