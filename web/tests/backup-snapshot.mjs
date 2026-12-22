import { browserExecutable } from './browser.mjs';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { writeFile, rm } from 'node:fs/promises';
import { chromium } from 'playwright-core';
const fixture = 'public/test-backup-snapshot.js';
const browser = await chromium.launch({ executablePath: browserExecutable(), headless: true });
try {
  const sdk = `
    export const collection=(_db,...parts)=>({path:parts.join('/'),clauses:[]});
    export const query=(base,...clauses)=>({...base,clauses:[...base.clauses,...clauses]});
    export const where=(...args)=>['where',...args], orderBy=(...args)=>['order',...args], limit=n=>['limit',n], startAfter=doc=>['after',doc.id];
    export const Timestamp={fromMillis:()=>0};
    function rows(q){return window.fixture.rooms[q.path.split('/')[1]]||[]}
    export async function getCountFromServer(q){const all=rows(q);return{data:()=>({count:q.clauses.some(c=>c[0]==='where')?all.filter(r=>r.retractedAt).length:all.length})}}
    export async function getDocsFromServer(q){
      if(q.path==='conversations')return{docs:Object.keys(window.fixture.rooms).map(id=>({id}))};
      let all=[...rows(q)].sort((a,b)=>a.at-b.at);const direction=q.clauses.find(c=>c[0]==='order')?.[2];if(direction==='desc')all.reverse();
      const after=q.clauses.find(c=>c[0]==='after')?.[1];if(after)all=all.slice(all.findIndex(r=>r.id===after)+1);
      const n=q.clauses.find(c=>c[0]==='limit')?.[1]||all.length;all=all.slice(0,n);
      if(direction!=='desc')window.fixture.reads+=all.length;
      const docs=all.map(row=>({id:row.id,data:()=>({...row,senderId:'synthetic',kind:'enc',ciphertext:row.id,sentAt:{seconds:row.at,nanoseconds:0,toMillis:()=>row.at*1000}})}));return{docs,size:docs.length};
    }`;
  const result = await build({ entryPoints: ['src/automaticBackup.ts'], bundle: true, write: false, format: 'esm', plugins: [{ name: 'synthetic-backend', setup(plugin) {
    plugin.onResolve({ filter: /^firebase\/firestore$/ }, () => ({ path:'sdk',namespace:'fixture' }));
    plugin.onResolve({ filter: /^\.\/firebase$/ }, () => ({ path:'firebase',namespace:'fixture' }));
    plugin.onResolve({ filter: /^\.\/(drive|appCache|backupDestination)$/ }, args => ({ path:args.path,namespace:'fixture' }));
    plugin.onLoad({ filter:/.*/, namespace:'fixture' }, args => ({ contents: args.path==='sdk'?sdk:args.path==='firebase'?'export const auth={currentUser:{uid:"synthetic"}},db={};':args.path==='./drive'?'export const uploadDrive=async()=>{},downloadDrive=async()=>{},driveSession=()=>null;':args.path==='./appCache'?'export const holdUpdate=()=>()=>{};':'export const completeBackupSetup=async()=>{};',loader:'js' }));
  } }] });
  await writeFile(fixture,result.outputFiles[0].text);
  const page=await browser.newPage();await page.route('**/src/main.tsx',route=>route.fulfill({contentType:'application/javascript',body:''}));await page.goto('http://127.0.0.1:5173/app/');
  const report=await page.evaluate(async()=>{
    const {createBackup}=await import('/app/test-backup-snapshot.js'); const {openBackup}=await import('/app/src/backup.ts');
    window.fixture={rooms:{a:[{id:'a1',at:1},{id:'a2',at:2},{id:'a3',at:3}],b:[{id:'b1',at:1},{id:'b2',at:2}]},reads:0};
    const engine={decrypt:async(_c,_s,id)=>id==='bad'?null:JSON.stringify({t:'text',b:'synthetic'}),exportBackupKeys:async()=> 'fixture-keys',roomKeyCount:async()=>1};
    async function save(password='abcdefgh1!'){window.fixture.reads=0;const bytes=await createBackup('synthetic',[],engine,password);return{reads:window.fixture.reads,archive:JSON.parse(await openBackup(bytes,password))}}
    const first=await save(),idle=await save();
    window.fixture.rooms.a.push({id:'a4',at:4});const changed=await save();
    window.fixture.rooms.a[0].retractedAt=1;const retracted=await save();
    window.fixture.rooms.b.shift();const deleted=await save();
    delete window.fixture.rooms.b;const left=await save();
    window.fixture.rooms.a.push({id:'bad',at:5});const partial=await save();window.fixture.rooms.a.pop();
    const passwordChanged=await save('different1!');
    window.fixture.rooms.c=Array.from({length:501},(_,i)=>({id:'c'+i,at:i+1}));const paged=await save('different1!');
    return{first:first.reads,idle:idle.reads,changed:changed.reads,retracted:retracted.reads,retractedIds:retracted.archive.messages.map(r=>r.m),deleted:deleted.reads,deletedIds:deleted.archive.messages.map(r=>r.m),leftIds:left.archive.messages.map(r=>r.c),partialIds:partial.archive.messages.map(r=>r.m),passwordChanged:passwordChanged.reads,paged:paged.archive.messages.length};
  });
  assert.equal(report.first,5);assert.equal(report.idle,0);assert.equal(report.changed,4);assert.equal(report.retracted,4);assert.ok(!report.retractedIds.includes('a1'));assert.equal(report.deleted,1);assert.ok(!report.deletedIds.includes('b1'));assert.ok(report.leftIds.every(id=>id==='a'));// 読めない1件のために、ほかの全部の保存をやめない。
  assert.deepEqual(report.partialIds.sort(),['a2','a3','a4']);assert.equal(report.passwordChanged,4);assert.equal(report.paged,504);
  console.log('PASS backup mirror: zero body reads when unchanged; only changed room reread; old retraction/deletion/membership removal; one unreadable message is left out without losing the rest; password change rebuild; 501-message pagination.');
} finally{await browser.close();await rm(fixture,{force:true});}
