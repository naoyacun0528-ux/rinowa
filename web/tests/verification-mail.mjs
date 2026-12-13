import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const base='http://127.0.0.1:5173/rinowa/app/';
const src=await(await fetch(base+'src/firebase.ts')).text(),authPath=src.match(/"([^"\n]*firebase_auth\.js[^"\n]*)"/)[1];
const browser=await chromium.launch({executablePath:browserExecutable(),headless:true});
try {
 const p=await browser.newPage();await p.route('**/src/main.tsx',r=>r.fulfill({contentType:'text/javascript',body:''}));
 await p.route('**/src/accountSetup.ts',async r=>{const response=await r.fetch();await r.fulfill({response,body:(await response.text()).replaceAll('import.meta.env.VITE_FIREBASE_EMULATOR === "1"','false')});});
 let status=200,body={ok:true},requests=0,sends=0,failFallback=false;
 await p.route('**/account-mail.php',r=>{requests++;return r.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});});
 await p.route('**/accounts:sendOobCode?*',async r=>{sends++;if(failFallback)await r.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:{message:'TOO_MANY_ATTEMPTS_TRY_LATER'}})});else await r.continue();});
 await p.goto(base);await p.evaluate(async authPath=>{const {auth}=await import('/rinowa/app/src/firebase.ts');if(!auth.emulatorConfig)throw Error('Emulator required');const sdk=await import(authPath);window.user=(await sdk.createUserWithEmailAndPassword(auth,`synthetic-mail-${Date.now()}@example.test`,'Testmail!123')).user;window.mail=(await import('/rinowa/app/src/accountSetup.ts')).accountMail;},authPath);
 async function send(kind='verify',resend=false){return p.evaluate(async({kind,resend})=>{try{return await window.mail(window.user,kind,resend);}catch{return {failed:true};}},{kind,resend});}
 assert.equal((await send()).pending,undefined);assert.equal(sends,0);
 status=503;assert.equal((await send()).pending,false);assert.equal(sends,1);
 status=200;body={ok:true,pending:true};assert.equal((await send()).pending,false);assert.equal(sends,2);
 const before=requests;assert.equal((await send('verify',true)).pending,false);assert.equal(requests,before);assert.equal(sends,3);
 failFallback=true;assert.equal((await send()).failed,true);assert.equal(sends,4,'Failed fallback is not sent twice');
 status=503;assert.equal((await send('complete')).failed,true);assert.equal(sends,4,'Completion mail never creates an unrelated verification send');
 console.log('PASS: service success, service failure, queued send, independent resend, throttled fallback, completion isolation. Local emulator only.');
}finally{await browser.close();}
