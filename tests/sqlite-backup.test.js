import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {backupDatabase} from '../server/sqlite-backup.js';

test('database backups preserve stored data', async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-backup-'));
  const sourcePath=path.join(directory,'source.sqlite');
  const backupPath=path.join(directory,'backup.sqlite');
  const source=new DatabaseSync(sourcePath);
  source.exec("CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES('preserved');");

  try{
    await backupDatabase(source,backupPath);
    const copy=new DatabaseSync(backupPath);
    try{
      assert.equal(copy.prepare('SELECT value FROM sample').get().value,'preserved');
    }finally{
      copy.close();
    }
  }finally{
    source.close();
    fs.rmSync(directory,{recursive:true,force:true});
  }
});
