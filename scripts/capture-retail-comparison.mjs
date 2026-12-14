import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import puppeteer from 'puppeteer';
import {createPlatform} from '../server/platform.js';
import {seedDrogariaNacional} from '../server/retail-seed.js';
import {createAuth} from '../server/auth.js';

const root=path.resolve(import.meta.dirname,'..'),out=path.join(root,'artifacts','drogaria-vs-oficina'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-retail-visual-'));
fs.mkdirSync(out,{recursive:true});
const platform=createPlatform(temp,{noAutoStart:true,env:{},dist:path.join(root,'dist')}),server=createServer(platform.app);
const forbidden=/oficina|moto|placa|bancada|óleo/i;
const password='visual-check-password-2026';
try{
 const made=seedDrogariaNacional({platform,actor:'visual-check'}),retailStore=platform.getRuntime(made.company.id).store,officeStore=platform.legacyStore;
 officeStore.saveSettings({name:'Moto Sigma'});
 createAuth(officeStore,{cookieName:'motobot_session',cookiePath:'/'}).createUser({name:'Gerente Oficina',email:'office@visual.test',password,role:'manager'});
 createAuth(retailStore,{cookieName:'motobot_'+made.company.id.replaceAll('-',''),cookiePath:'/w/drogaria-nacional'}).createUser({name:'Gerente Drogaria',email:'retail@visual.test',password,role:'manager'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
 const browser=await puppeteer.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',args:['--no-sandbox']});
 try{
  for(const width of [390,1440]){
   for(const key of ['office','retail']){
    const prefix=key==='office'?'':'/w/drogaria-nacional',email=key==='office'?'office@visual.test':'retail@visual.test';
    const context=await browser.createBrowserContext(),page=await context.newPage();await page.setViewport({width,height:width===390?844:980,deviceScaleFactor:1});
    await page.goto(base+prefix+'/',{waitUntil:'networkidle0'});await page.screenshot({path:path.join(out,`login-${key}-${width}.png`),fullPage:true});
    await page.$eval('input[type="email"]',(e,value)=>{e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},email);await page.$eval('input[type="password"]',(e,value)=>{e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));},password);await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>/Entrar/.test(b.innerText))?.click());await page.waitForSelector('main#workspace h1',{timeout:15000});
    await page.goto(base+prefix+'/operacao',{waitUntil:'networkidle0'});await page.waitForSelector('main#workspace h1');
    if(key==='retail'){
      for(const route of ['/operacao','/atendimento','/agenda','/clientes','/servicos','/estoque','/campanhas','/oportunidades','/empresa']){
        await page.goto(base+prefix+route,{waitUntil:'networkidle0'});const rendered=await page.$eval('body',e=>e.innerText);const match=rendered.match(forbidden);if(match)throw Error(`Texto proibido renderizado em Drogaria ${route}: ${match[0]}`);
      }
      await page.goto(base+prefix+'/operacao',{waitUntil:'networkidle0'});
    }
    await page.screenshot({path:path.join(out,`operacao-${key}-${width}.png`),fullPage:true});
    await page.goto(base+prefix+'/apresentacao',{waitUntil:'networkidle0'});await page.screenshot({path:path.join(out,`publica-${key}-${width}.png`),fullPage:true});
    await page.close();await context.close();
   }
   for(const kind of ['login','operacao','publica']){
    const office=fs.readFileSync(path.join(out,`${kind}-office-${width}.png`)).toString('base64'),retail=fs.readFileSync(path.join(out,`${kind}-retail-${width}.png`)).toString('base64'),w=width*2;
    const compare=await browser.newPage({viewport:{width:w,height:width===390?900:1040},deviceScaleFactor:1});
    await compare.setContent(`<html><style>*{box-sizing:border-box}body{margin:0;font:16px Arial;background:#ddd}.pair{display:grid;grid-template-columns:${width}px ${width}px;gap:0}.tag{height:32px;padding:8px;background:#111;color:white;text-align:center}.pair img{display:block;width:${width}px;height:auto}</style><div class="pair"><section><div class="tag">OFICINA · ${width}px</div><img src="data:image/png;base64,${office}"></section><section><div class="tag">DROGARIA NACIONAL · ${width}px</div><img src="data:image/png;base64,${retail}"></section></div></html>`,{waitUntil:'load'});
    await compare.screenshot({path:path.join(out,`comparacao-${kind}-${width}.png`),fullPage:true});await compare.close();
   }
  }
  console.log(`Capturas e varredura gravadas em ${out}`);
 }finally{await browser.close();}
}finally{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(temp,{recursive:true,force:true});}
