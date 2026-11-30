import fs from 'node:fs';
import path from 'node:path';

// Deployment uses one container and stops the previous one before mounting this profile.
// Chromium stores the old container hostname in its symlinks, so they survive an otherwise clean restart.
export function clearStaleBrowserLocks(profileDir,{filesystem=fs,platform=process.platform,procRoot='/proc'}={}){
  if(platform!=='linux')return 0;
  const profileFlag='--user-data-dir='+path.resolve(profileDir);
  for(const pid of filesystem.readdirSync(procRoot).filter(p=>/^\d+$/.test(p))){
    let command;try{command=filesystem.readFileSync(path.join(procRoot,pid,'cmdline'),'utf8');}catch(e){if(['ENOENT','ESRCH'].includes(e.code))continue;throw e;}
    if(command.split('\0').includes(profileFlag))throw Error('O navegador anterior ainda está usando a sessão. Aguarde seu encerramento para reconectar.');
  }
  let removed=0;
  for(const name of ['SingletonLock','SingletonCookie','SingletonSocket']){const file=path.join(profileDir,name);try{const stat=filesystem.lstatSync(file);if(!stat.isSymbolicLink()&&!stat.isFile())throw Error('Arquivo de bloqueio inesperado no perfil do navegador.');filesystem.unlinkSync(file);removed++;}catch(e){if(e.code!=='ENOENT')throw e;}}
  return removed;
}
