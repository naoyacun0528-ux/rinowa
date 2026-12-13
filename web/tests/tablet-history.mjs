import { testOutputURL } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright-core';
const base='http://127.0.0.1:5173/rinowa/app/';
const src=await(await fetch(base+'src/firebase.ts')).text();
const deps=Object.fromEntries(['auth','firestore'].map(n=>[n,src.match(new RegExp(`"([^"\\n]*firebase_${n}\\.js[^"\\n]*)"`))[1]]));
const main=await(await fetch(base+'src/main.tsx')).text();deps.crypto=main.match(/from\s+"([^"]*\/src\/crypto\.ts[^"]*)"/)[1];
const out=testOutputURL(import.meta.url);await mkdir(out,{recursive:true});
const kind=process.env.TEST_ENGINE||'chromium';
const browser=await(kind==='webkit'?webkit.launch({headless:true}):chromium.launch({executablePath:browserExecutable(),headless:true}));
const prefix=`synthetic-tablet-${Date.now()}`;
async function device(subject,tablet=false,delay=false){
 const p=await browser.newPage({viewport:tablet?{width:1024,height:768}:{width:390,height:844},...(tablet?{userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15'}:{})});
 await p.route('**/src/main.tsx',r=>r.fulfill({contentType:'text/javascript',body:''}));
 if(delay)await p.route('**/src/crypto.ts*',async r=>{
  const reply=await r.fetch();let text=await reply.text();text=text.replace('setDoc,','setDoc as realSetDoc,');
  text+=`\nconst setDoc=async(...args)=>{if(args[0].id.startsWith('history-sync-')){window.requestPrimed=window.engine.historyRequest===args[1].request;window.heldRequest=true;}const result=await realSetDoc(...args);if(args[0].id.startsWith('history-sync-')){await new Promise(resolve=>{window.releaseRequest=resolve;});window.heldRequest=false;}return result;};`;
  await r.fulfill({response:reply,body:text});
 });
 p.on('pageerror',e=>console.log('FIXTURE PAGE ERROR',e.message));await p.goto(base);
 await p.evaluate(async({deps,subject,tablet})=>{
  if(tablet){Object.defineProperty(navigator,'platform',{configurable:true,value:'MacIntel'});Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:5});}
  const {auth,db}=await import('/rinowa/app/src/firebase.ts');if(!auth.emulatorConfig)throw Error('Local emulator required');window.fs=await import(deps.firestore);window.db=db;
  const sdk=await import(deps.auth);window.user=(await sdk.signInWithCredential(auth,sdk.GoogleAuthProvider.credential(JSON.stringify({sub:subject,email:subject+'@example.test',email_verified:true})))).user;
  window.uid=window.user.uid;localStorage.setItem(`rinowa-setup-step:${window.uid}`,'done');
  await window.fs.setDoc(window.fs.doc(db,'users',window.uid),{displayName:subject,inviteCode:'TABLETTEST'});
  window.deps=deps;const {WebCrypto}=await import(deps.crypto);if(!tablet)window.engine=await WebCrypto.open(window.uid);
 },{deps,subject,tablet});return p;
}
try{
 const source=await device(prefix+'-owner'),sender=await device(prefix+'-peer');
 const ids=await Promise.all([source,sender].map(p=>p.evaluate(()=>window.uid)));
 await source.evaluate(()=>window.engine.pump());await sender.evaluate(()=>window.engine.pump());
 const rooms=[0,1,2].map(n=>prefix+'-room-'+n);
 await sender.evaluate(async({ids,rooms})=>{
  const {doc,setDoc,Timestamp}=window.fs;
  for(const [index,room]of rooms.entries()){
   await setDoc(doc(window.db,'conversations',room),{type:'direct',memberIds:ids,acceptedBy:[ids[1]],lastMessageAt:Timestamp.now(),lastMessage:null});
   for(let n=0;n<4;n++){
    const ciphertext=await window.engine.encrypt(room,ids,JSON.stringify({t:'text',b:`Synthetic room ${index} message ${n}`}));
    await setDoc(doc(window.db,'conversations',room,'messages','m'+n),{senderId:ids[1],kind:'enc',ciphertext,sentAt:Timestamp.fromMillis(Date.now()+n),reactions:{}});
   }
   await setDoc(doc(window.db,'conversations',room),{lastMessageAt:Timestamp.now(),lastMessage:{kind:'enc',preview:'🔒 メッセージ',senderId:ids[1]}},{merge:true});
  }
 },{ids,rooms});
 await source.evaluate(async rooms=>{await window.engine.receive();for(const room of rooms){await window.fs.updateDoc(window.fs.doc(window.db,'conversations',room),{acceptedBy:window.fs.arrayUnion(window.uid)});const snapshot=await window.fs.getDocs(window.fs.collection(window.db,'conversations',room,'messages'));for(const row of snapshot.docs){const data=row.data();if(!(await window.engine.decryptStatus(room,data.senderId,data.ciphertext)).plaintext)throw Error('Source fixture must be readable');}}await window.engine.startHistorySync();},rooms);
 const tablet=await device(prefix+'-owner',true,true);
 await tablet.evaluate(async()=>{
  const {WebCrypto}=await import(window.deps.crypto),open=WebCrypto.open;
  WebCrypto.open=async(...args)=>{window.engine=await open.apply(WebCrypto,args);window.steps=[];for(const method of ['pump','upload','queryKeys','receiveLocked','startHistorySync']){const original=window.engine[method].bind(window.engine);window.engine[method]=async(...a)=>{window.steps.push(method+':start');try{const v=await original(...a);window.steps.push(method+':done');return v;}catch(e){window.steps.push(method+':failed:'+String(e));throw e;}}}window.processed=[];const machine=window.engine.machine,receive=machine.receiveSyncChanges.bind(machine);machine.receiveSyncChanges=async(...args)=>{const items=await receive(...args);for(const item of items){let event;try{event=JSON.parse(item.rawEvent);}catch{}window.processed.push({kind:item.constructor.name,type:event?.type,senderMatches:event?.sender===`@${window.uid}:lowan.local`,requestMatches:event?.content?.request===window.engine.historyRequest});}return items;};const r=window.engine.receive.bind(window.engine);window.engine.receive=()=>r().catch(e=>{window.receiveError=String(e);throw e;});return window.engine;};
  window.hadReadable=false;window.loadingRegressions=0;
  new MutationObserver(()=>{const messages=document.querySelector('.messages');if(!messages)return;const readable=messages.querySelectorAll('.text-bubble').length;if(readable)window.hadReadable=true;if(window.hadReadable&&!readable&&messages.querySelector('.pending-message'))window.loadingRegressions++;}).observe(document.getElementById('root'),{childList:true,subtree:true});
 });
 await tablet.unroute('**/src/main.tsx');await tablet.evaluate(()=>import('/rinowa/app/src/main.tsx?fixture='+Date.now()));
 try{await tablet.waitForFunction(()=>window.heldRequest===true);}catch(e){console.log('FIXTURE STATE',await tablet.evaluate(()=>({text:document.body.innerText,started:!!window.engine,held:window.heldRequest,primed:window.requestPrimed,steps:window.steps})));throw e;}
 try{await tablet.waitForFunction(()=>[...document.querySelectorAll('.chat-preview')].filter(n=>n.textContent.includes('Synthetic room')).length===3,{},{timeout:20000});}catch(e){console.log('SYNTHETIC DIAGNOSTIC',await tablet.evaluate(async()=>({text:document.body.innerText,primed:window.requestPrimed,held:window.heldRequest,processed:window.processed,receiveError:window.receiveError,roomKeys:JSON.parse(await window.engine.exclusive(()=>window.engine.machine.exportRoomKeys(()=>true))).length,inbox:(await window.fs.getDocs(window.fs.collection(window.db,'users',window.uid,'toDevice'))).docs.map(doc=>{const d=doc.data(),body=JSON.parse(d.body);return {targetMatch:d.recipientDeviceId===window.engine.device,senderSelf:d.senderId===window.uid,bodyFields:Object.keys(body),ownCipher:!!body.ciphertext?.[window.engine.machine.identityKeys.curve25519.toBase64()]};})})));console.log('SYNTHETIC SOURCE',await source.evaluate(()=>({answered:window.engine.historySent.size,closed:window.engine.closed,keys:window.engine.machine.roomKeyCounts})));throw e;}
 assert.equal(await tablet.evaluate(()=>window.requestPrimed),true);
 assert.equal(await tablet.evaluate(()=>window.heldRequest),true,'Encrypted history arrives before request write acknowledgment');
 await tablet.evaluate(()=>window.releaseRequest());
 console.log(`PASS ${kind}: new desktop-UA iPad login decrypts all three existing direct-chat previews before held acknowledgment returns.`);
 for(const [index,room]of rooms.entries()){
  await tablet.evaluate(()=>{window.hadReadable=false;});
  await tablet.getByRole('button',{name:new RegExp(`Synthetic room ${index} message 3`)}).click();
  await tablet.locator('.messages .text-bubble').filter({hasText:`Synthetic room ${index} message 3`}).waitFor();
  await tablet.waitForFunction(()=>document.querySelectorAll('.pending-message').length===0&&document.querySelectorAll('.messages .text-bubble').length===4);
  // 新しい更新の SDK 処理が遅くても、もう読める行はすべて残す。
  await sender.evaluate(async({room,index,peer})=>{const {doc,setDoc,Timestamp}=window.fs;const ciphertext=await window.engine.encrypt(room,[peer,window.uid],JSON.stringify({t:'text',b:`Synthetic new ${index}`}));await setDoc(doc(window.db,'conversations',room,'messages','new'),{senderId:window.uid,kind:'enc',ciphertext,sentAt:Timestamp.now(),reactions:{}});},{room,index,peer:ids[0]});
  await tablet.locator('.messages .text-bubble').filter({hasText:`Synthetic new ${index}`}).waitFor();
  assert.equal(await tablet.locator('.messages .text-bubble').count(),5);
 }
 await tablet.screenshot({path:new URL(`tablet-${kind}.png`,out).pathname.replace(/^\/([A-Za-z]:)/,'$1')});
 assert.equal(await tablet.evaluate(()=>window.loadingRegressions),0);
 console.log(`PASS ${kind}: three direct conversations render inline, incoming message preserves existing plaintext, no loading regression.`);
 await tablet.evaluate(async()=>{window.hadReadable=false;window.dispatchEvent(new Event('rinowa-history-synced'));});
 await tablet.waitForFunction(()=>document.querySelectorAll('.messages .text-bubble').length===5);
 assert.equal(await tablet.evaluate(()=>window.loadingRegressions),0);
 console.log(`PASS ${kind}: key-sync rerender preserves already displayed messages.`);
}finally{await browser.close();}
