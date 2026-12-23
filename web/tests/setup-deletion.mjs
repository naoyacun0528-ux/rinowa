import { testOutputURL } from './testFiles.mjs';
import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const base='http://127.0.0.1:5173/app/';
const src=await(await fetch(base+'src/firebase.ts')).text(), main=await(await fetch(base+'src/main.tsx')).text();
const deps=Object.fromEntries(['auth','firestore'].map(n=>[n,src.match(new RegExp(`"([^"\\n]*firebase_${n}\\.js[^"\\n]*)"`))[1]]));
for(const n of ['react','react-dom_client'])deps[n]=main.match(new RegExp(`"([^"\\n]*/${n}\\.js[^"\\n]*)"`))[1];
const browser=await chromium.launch({executablePath:browserExecutable(),headless:true});
const out=testOutputURL(import.meta.url);await mkdir(out,{recursive:true});
async function blank(options={}){const page=await browser.newPage({viewport:{width:390,height:844},...options});await page.route('**/src/main.tsx',r=>r.fulfill({contentType:'text/javascript',body:''}));await page.goto(base);return page;}
async function setup(page,{standalone=false,saved=null,permission='default',prompt=null}={}){
 await page.evaluate(async({deps,standalone,saved,permission,prompt})=>{
  Object.defineProperty(navigator,'standalone',{configurable:true,value:standalone});window.fixture={calls:0,active:false};
  const FakeNotification=function(){};FakeNotification.permission=permission;FakeNotification.requestPermission=()=>{window.fixture.calls++;window.fixture.active=navigator.userActivation.isActive;return Promise.resolve('denied');};Object.defineProperty(window,'Notification',{configurable:true,value:FakeNotification});
  if(saved!==null)localStorage.setItem('rinowa-setup-step:synthetic',saved);
  await import('/app/src/browserSupport.ts');if(prompt){const ev=new Event('beforeinstallprompt');ev.prompt=async()=>{window.fixture.calls++;window.fixture.active=navigator.userActivation.isActive;};ev.userChoice=Promise.resolve({outcome:prompt});window.dispatchEvent(ev);}
  const react=await import(deps.react),root=await import(deps['react-dom_client']);const h=react.createElement||react.default.createElement;const {GettingStarted}=await import('/app/src/GettingStarted.tsx');(root.createRoot||root.default.createRoot)(document.getElementById('root')).render(h(GettingStarted,{uid:'synthetic',backup:()=>h('p',{id:'synthetic-backup'},'Synthetic backup step'),backupReady:false,onCompleted:()=>{window.fixture.completed=true},onSignOut:()=>{}}));
 },{deps,standalone,saved,permission,prompt});
}
try{
 const ios='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
 for(const ua of [ios,ios.replace('Version/18.0','CriOS/140.0.0'),'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15']){
  const p=await blank({userAgent:ua});if(ua.includes('Macintosh'))await p.evaluate(()=>{Object.defineProperty(navigator,'platform',{configurable:true,value:'MacIntel'});Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:5});});await setup(p,{saved:'1'});
  await p.getByRole('heading',{name:'ホーム画面に追加',exact:true}).waitFor();assert.equal(await p.getByRole('button',{name:'追加後の通知設定へ'}).count(),0);assert.equal(await p.getByRole('button',{name:'通知をオンにする',exact:true}).count(),0);assert.equal(await p.locator('.install-guide li').count(),3);assert.equal(await p.evaluate(()=>window.fixture.calls),0);
  if(ua===ios)await p.screenshot({path:new URL('iphone-install.png',out).pathname.replace(/^\/([A-Za-z]:)/,'$1')});await p.getByRole('button',{name:'通知なしでブラウザを使う'}).click();await p.locator('#synthetic-backup').waitFor();await p.close();
 }
 console.log('PASS iPhone Safari/Chrome and desktop-UA iPad: honest manual install, old-step recovery, no disabled-notification dead end.');
 const p=await blank({userAgent:ios});await setup(p,{standalone:true});await p.getByRole('button',{name:'通知をオンにする',exact:true}).click();await p.getByRole('status').filter({hasText:'端末の「設定」'}).waitFor();assert.deepEqual(await p.evaluate(()=>window.fixture),{calls:1,active:true});await p.screenshot({path:new URL('iphone-notification.png',out).pathname.replace(/^\/([A-Za-z]:)/,'$1')});await p.close();
 const permitted=await blank({userAgent:ios});await setup(permitted,{standalone:true,permission:'granted'});await permitted.getByRole('button',{name:'通知をオンにする',exact:true}).waitFor();assert.equal(await permitted.locator('#synthetic-backup').count(),0);await permitted.close();
 const a=await blank({userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36'});await setup(a,{prompt:'accepted'});await a.getByRole('button',{name:'ホーム画面に追加',exact:true}).click();await a.getByRole('button',{name:'通知をオンにする',exact:true}).waitFor();assert.deepEqual(await a.evaluate(()=>window.fixture),{calls:1,active:true});assert.equal(await a.evaluate(async()=>!!(await import('/app/src/browserSupport.ts')).availableInstallPrompt()),false);await a.close();
 console.log('PASS installed app registers even with OS permission granted; permission/install dialog called inside tap; install prompt consumed.');
 const done=await blank();await setup(done,{saved:'3'});await done.getByRole('heading',{name:'準備ができました'}).waitFor();
 // 全画面（ポップアップの小さな箱ではない）で、進み具合の点が4つ、最後の1枚から「はじめる」で終わる。
 await done.addStyleTag({url:base+'src/style.css?direct'});await done.waitForTimeout(500);const box=await done.locator('.setup-card').boundingBox();assert.ok(box.height>=844-1&&box.width>=390-1);assert.equal(await done.locator('.setup-dots span').count(),4);assert.equal(await done.locator('.setup-dots span.on').count(),1);
 await done.screenshot({path:new URL('setup-done.png',out).pathname.replace(/^\/([A-Za-z]:)/,'$1')});
 await done.getByRole('button',{name:'はじめる'}).click();assert.equal(await done.evaluate(()=>window.fixture.completed),true);await done.close();
 console.log('PASS full-screen setup: progress dots, last welcome slide, start button completes.');
 // アカウント本体も、端末の記録も残っていないこと。
 async function gone(uid){
  const owner={Authorization:'Bearer owner','Content-Type':'application/json'};
  const found=await (await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/echo-cfe37/accounts:lookup',{method:'POST',headers:owner,body:JSON.stringify({localId:[uid]})})).json();assert.equal(found.users,undefined,'アカウント本体が残っている');
  for(const path of ['cryptoDevices','trustedDevices','devices'])assert.deepEqual((await (await fetch(`http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents/users/${uid}/${path}`,{headers:owner})).json()).documents||[],[],path);
 }
 async function deletion(kind){
  const p=await blank(),seed=`synthetic-delete-${Date.now()}-${Math.random()}`;
  await p.route('**/src/googleLogin.ts',r=>r.fulfill({contentType:'text/javascript',body:`import { GoogleAuthProvider } from '${deps.auth}';export const prepareGoogleLogin=async()=>{};export function googleCredential(){window.proofActive=navigator.userActivation.isActive;if(window.proofMode==='cancel')return Promise.reject(new Error('本人確認を中止しました'));const id=window.proofMode==='wrong'?'unrelated-synthetic':window.googleSubject;const token=JSON.stringify({sub:id,email:id+'@example.test',email_verified:true,iss:'https://accounts.google.com',aud:'synthetic'});return Promise.resolve(GoogleAuthProvider.credential(token));}` }));
  await p.evaluate(async({deps,seed,kind})=>{
   const {auth,db}=await import('/app/src/firebase.ts');if(!auth.emulatorConfig)throw Error('Emulator required');const sdk=await import(deps.auth),fs=await import(deps.firestore);window.fs=fs;window.db=db;window.auth=auth;window.googleSubject=seed;window.proofMode='correct';let user;
   if(kind==='password')user=(await sdk.createUserWithEmailAndPassword(auth,seed+'@example.test','Test123!')).user;else{const token=JSON.stringify({sub:seed,email:seed+'@example.test',email_verified:true,iss:'https://accounts.google.com',aud:'synthetic'});user=(await sdk.signInWithCredential(auth,sdk.GoogleAuthProvider.credential(token))).user;if(kind==='linked'){await sdk.updatePassword(user,'Test123!');await user.reload();};}
   if(kind==='password'){const response=await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:update?key=synthetic',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer owner'},body:JSON.stringify({localId:user.uid,emailVerified:true})});if(!response.ok)throw Error('Local verification failed');await user.reload();await user.getIdToken(true);}const {WebCrypto}=await import('/app/src/crypto.ts');const engine=await WebCrypto.open(user.uid);await engine.ensureTrusted();if(engine.trustState!=='trusted')throw Error('device not verified');await engine.pump();user=auth.currentUser;window.uid=user.uid;await fs.setDoc(fs.doc(db,'users',user.uid),{displayName:'Synthetic deletion',inviteCode:'DELETETEST'});await fs.setDoc(fs.doc(db,'users',user.uid,'devices','synthetic-device'),{fcmToken:'synthetic-token',platform:'web'});
   const react=await import(deps.react),root=await import(deps['react-dom_client']),h=react.createElement||react.default.createElement,{Account}=await import('/app/src/Account.tsx');window.errors=[];(root.createRoot||root.default.createRoot)(document.getElementById('root')).render(h(Account,{user,profile:{displayName:'Synthetic deletion'},chats:[],engine,onProfile:()=>{},onBack:()=>{},onError:error=>window.errors.push(error),page:'delete',onPage:()=>{}}));
  },{deps,seed,kind});return p;
 }
 for(const kind of ['google','linked']){
  const p=await deletion(kind),btn=p.getByRole('button',{name:'Googleで本人確認して削除'});await btn.waitFor();assert.equal(await p.getByLabel('現在のパスワード').count(),0);assert.equal(await btn.isEnabled(),false);
  if(kind==='linked'){assert.equal(await p.getByLabel('本人確認の方法').inputValue(),'google.com');await p.getByLabel('本人確認の方法').selectOption('password');await p.getByLabel('現在のパスワード').waitFor();await p.getByLabel('本人確認の方法').selectOption('google.com');}
  await p.getByLabel('削除することを確認しました').check();
  for(const mode of ['cancel','wrong']){await p.evaluate(mode=>window.proofMode=mode,mode);await btn.click();await p.waitForFunction(()=>!document.querySelector('button.danger').disabled);assert.deepEqual(await p.evaluate(async()=>({user:window.auth.currentUser.uid===window.uid,profile:(await window.fs.getDoc(window.fs.doc(window.db,'users',window.uid))).exists(),push:(await window.fs.getDoc(window.fs.doc(window.db,'users',window.uid,'devices','synthetic-device'))).exists()})),{user:true,profile:true,push:true});}
  assert.equal(await p.evaluate(()=>window.proofActive),true);const uid=await p.evaluate(()=>window.uid);await p.evaluate(()=>window.proofMode='correct');const navigation=p.waitForEvent('framenavigated',f=>f===p.mainFrame());await btn.click();await navigation;const missing=await fetch(`http://127.0.0.1:8080/v1/projects/echo-cfe37/databases/(default)/documents/users/${uid}`,{headers:{Authorization:'Bearer owner'}});assert.equal(missing.status,404);await gone(uid);await p.close();
 }
 const pw=await deletion('password');await pw.getByLabel('現在のパスワード').waitFor();await pw.getByLabel('削除することを確認しました').check();const remove=pw.getByRole('button',{name:'アカウントを削除',exact:true});assert.equal(await remove.isEnabled(),false);await pw.getByLabel('現在のパスワード').fill('Wrong123!');await remove.click();await pw.waitForFunction(()=>window.errors.length>0);assert.equal(await pw.evaluate(()=>window.auth.currentUser.uid===window.uid),true);await pw.getByLabel('現在のパスワード').fill('Test123!');const closing=await pw.evaluate(()=>window.uid);const navigation=pw.waitForEvent('framenavigated',f=>f===pw.mainFrame());await remove.click();await navigation;await gone(closing);await pw.close();
 console.log('PASS real Auth/Firestore emulator deletion: Google-only/linked account no password; cancel/wrong-account preserve profile/push; password user requires correct password.');
}catch(error){for(const p of browser.contexts().flatMap(c=>c.pages()))if(!p.isClosed())console.log(await p.evaluate(()=>({body:document.body.innerText,errors:window.errors})));throw error;}finally{await browser.close();}
