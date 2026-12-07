import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=file=>fs.readFileSync(path.join(root,file));
const pngSignature=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);

test('every icon referenced by index.html ships in public/ and is a valid image',()=>{
  const html=read('index.html').toString('utf8');
  const hrefs=[...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map(match=>match[1]);
  assert.deepEqual(hrefs.sort(),['/apple-touch-icon.png','/favicon-32.png','/favicon.ico']);
  for(const href of hrefs){
    const file=read(path.join('public',href));
    if(href.endsWith('.png'))assert.deepEqual(file.subarray(0,8),pngSignature,href);
    else{assert.equal(file.readUInt16LE(0),0);assert.equal(file.readUInt16LE(2),1);assert.ok(file.readUInt16LE(4)>=1);}
  }
});

test('the Kodex logo and theme are wired into the interface and the Docker build copies public/',()=>{
  assert.deepEqual(read(path.join('public','logo-kodex.png')).subarray(0,8),pngSignature);
  for(const source of ['src/AppShell.jsx','src/Auth.jsx'])assert.match(read(source).toString('utf8'),/\/logo-kodex\.png/);
  assert.match(read('src/main.jsx').toString('utf8'),/import '\.\/kodex-theme\.css';/);
  const theme=read('src/kodex-theme.css').toString('utf8');
  for(const token of ['--bg-base:#1E2226','--bg-chrome:#23272B','--bg-surface:#262B30','--bg-input:#1B1F23','--lime:#76D600','--lime-hover:#84E800'])assert.ok(theme.includes(token),token);
  assert.match(read('Dockerfile').toString('utf8'),/^COPY public \.\/public$/m);
});