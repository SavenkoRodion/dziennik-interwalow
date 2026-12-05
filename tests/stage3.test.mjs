import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fresh,legacyState,migrateState} from '../js/migration.js';
import {commitGenerations,hydrate,checkpointKey,revise,validateCollections} from '../js/collections.js';
import {KEY,captureRecovery} from '../js/recovery.js';
import {migrationCopy} from '../js/storage.js';
import {EVENTS_KEY} from '../js/metrics.js';
import {makeRequest,reviewResponse,applyReview,undoBatch} from '../js/cluster-ai.js';
import {encodeBackup,encodeDecisions,decodeBackup,resolveImport,importPlan} from '../js/exchange.js';
import {daySegments,clusterProfile} from '../js/day-axis.js';

class Store extends Map{
 getItem(k){return this.get(k)??null;}
 setItem(k,v){if(this.fail?.(k))throw Error('quota');this.set(k,v);}
 removeItem(k){this.delete(k);}
}
const example=JSON.parse(readFileSync(new URL('../backup-testowy.json',import.meta.url),'utf8'));
const v3={...legacyState(migrateState(example)),localTransfer:{receipts:['accepted'],deleted:['old-id']}};
const event={id:'1'.repeat(32),type:'action',kind:'stop',at:100,offset:60};
const newCluster=id=>revise(null,{id,name:id,color:'#366bcd'});
test('sprawdzona kopia v3, aktywny pomiar, zdarzenia i rejestr 2a',async()=>{
 const old={...v3,session:{start:7,end:null},current:{start:11},editor:v3.entries[0].id};
 const raw=JSON.stringify(old),db=new Store([[KEY,raw],[EVENTS_KEY,JSON.stringify([event])]]);
 const checkpoint=migrationCopy(db,raw);
 assert.deepEqual(JSON.parse(checkpoint),{...old,events:[event]});
 assert.equal(db.getItem(KEY),raw);assert.equal(db.getItem(checkpointKey),checkpoint);
 const packet=await decodeBackup(checkpoint);
 assert.deepEqual(packet.events,[event]);
 assert.deepEqual(legacyState(migrateState(old)),old);
 assert.deepEqual(migrateState(old).entries,migrateState(old).entries);
 const broken=new Store([[KEY,raw]]);broken.fail=k=>k===checkpointKey;
 assert.throws(()=>migrationCopy(broken,raw));assert.equal(broken.getItem(KEY),raw);
});
test('skrót starego pliku zgadza się z potwierdzeniem obliczonym w 2a',async()=>{
 const canon=value=>Array.isArray(value)?'['+value.map(canon).join(',')+']':value&&typeof value==='object'?
  '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canon(value[k])).join(',')+'}':JSON.stringify(value);
 const {localTransfer,...old}=v3;
 const hash=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canon({incoming:old,events:[event]})))).toString('hex');
 const packet=await decodeBackup(JSON.stringify({...old,events:[event]}));
 assert.equal(packet.digest,hash);
 assert.equal(importPlan({...migrateState(old),localTransfer:{receipts:[hash]}},packet).repeated,true);
});
test('generacje, odtworzenie v4 i odczyt kopii ratunkowej 2a',async()=>{
 const db=new Store(),initial=fresh(),next={...initial,collections:{clusters:[newCluster('c')]},localTransfer:{deleted:['removed']}};
 const raw=commitGenerations(db,initial,next,null);
 const loaded=hydrate(db,JSON.parse(raw));assert.deepEqual(loaded,next);
 for(const packet of [await decodeBackup(encodeBackup(loaded,100,[event])),await decodeBackup(JSON.stringify(captureRecovery(db)))]){
  const restored=resolveImport(fresh(),packet,new Map(),{desktop:true});
  assert.deepEqual(restored.collections.clusters,next.collections.clusters);assert.equal(restored.journalId,next.journalId);
  assert.deepEqual(restored.localTransfer.deleted,['removed']);
 }
 const changed={...loaded,collections:{clusters:[newCluster('other')]}};
 db.fail=k=>k===KEY;
 assert.throws(()=>commitGenerations(db,loaded,changed,raw));
 assert.equal(db.size,2);assert.deepEqual(hydrate(db,JSON.parse(db.getItem(KEY))),next);
 assert.throws(()=>commitGenerations(db,loaded,changed,'stale'));
 db.fail=null;
 const another={...loaded,filter:'all'};commitGenerations(db,loaded,another,raw);
 assert.deepEqual(another.manifest,loaded.manifest);
 db.delete(loaded.manifest[0].key);assert.throws(()=>hydrate(db,JSON.parse(raw)));
});
async function aiFixture(){
 const state=migrateState({...v3,entries:[{id:'custom',start:1,end:2,note:'test note',tag:'',blocked:false}],editor:null});
 const {request,batch}=await makeRequest(state,0);
 state.collections.ai=[batch];const r=request.records[0];
 const response={format:'cluster-proposal/v1',batchId:batch.id,dictionary:[{id:'test',name:'Test',color:'#366bcd'}],
 proposals:[{entryId:r.entryId,sourceHash:r.sourceHash,quote:'note',reason:'test',clusterIds:['test'],kind:'single'}]};
 return {state,text:JSON.stringify(response),response,batch};
}
test('klasyfikacja, ponowienie, cofnięcie i ochrona późniejszych ręcznych zmian',async()=>{
 const {state,text,batch}=await aiFixture();
 const review=await reviewResponse(state,text);
 const collections=applyReview(state,review,new Map([['custom','accept']]));
 assert.equal(collections.classifications[0].entryRevision,state.entries[0].revisionId);
 assert.equal(state.entries[0].note,'test note');assert.equal(state.collections.classifications,undefined);
 const after={...state,collections};
 assert.match((await reviewResponse(after,text)).rows[0].blocked,/rozpatrzono/);
 assert.equal(undoBatch(collections,collections.ai[0]).classifications[0].kind,'unknown');
 const changed=revise(collections.classifications[0],{origin:'manual'});
 assert.deepEqual(undoBatch({...collections,classifications:[changed]},collections.ai[0]).classifications,[changed]);
 assert.equal(collections.ai[0].id,batch.id);
});
test('kompletność, cytat, słownik, hash oraz nieaktualne i ręczne źródła',async()=>{
 const {state,text,response}=await aiFixture();
 for(const patch of [{quote:'obcy cytat'},{sourceHash:'stary'},{clusterIds:['missing']}])
  await assert.rejects(reviewResponse(state,JSON.stringify({...response,proposals:[{...response.proposals[0],...patch}]})));
 await assert.rejects(reviewResponse(state,JSON.stringify({...response,proposals:[]})));
 state.collections.classifications=[{id:'custom',origin:'manual'}];
 assert.match((await reviewResponse(state,text)).rows[0].blocked,/Ręczne/);
 state.entries[0].note='zmiana';
 assert.match((await reviewResponse(state,text)).rows[0].blocked,/Zmienione/);
 state.entries=[];assert.match((await reviewResponse(state,text)).rows[0].blocked,/usunięte/);
});
test('decyzje z laptopa, konflikt obu wersji, niezgodny dziennik i zmienione źródło',async()=>{
 const {state,text}=await aiFixture();
 const review=await reviewResponse(state,text),collections=applyReview(state,review,new Map([['custom','accept']]));
 const desktop={...state,collections,format:'cluster-decisions/v1',entries:[],current:null,session:null,editor:null};
 const store=new Store();commitGenerations(store,fresh(),desktop,null);
 const packet=await decodeBackup(encodeDecisions(desktop,100));
 const imported=resolveImport(state,packet,new Map());
 assert.deepEqual(imported.collections.classifications,collections.classifications);assert.equal(imported.entries.length,1);
 assert.throws(()=>importPlan(fresh(),packet),/innego/);
 assert.deepEqual(importPlan({...state,entries:[revise(state.entries[0],{note:'edited'})]},packet).stale,['custom']);
 const local={...state,collections:{...state.collections,clusters:[newCluster('test')]}};
 const [conflict]=importPlan(local,packet).collectionConflicts;
 assert.throws(()=>resolveImport(local,packet,new Map()));
 assert.equal(resolveImport(local,packet,new Map([[conflict.key,'local']])).collections.clusters[0].name,'test');
});
test('doba 23/25 godzin, północ, unia, wzmianki mieszane i otwarty pomiar',()=>{
 const state=fresh(),hour=3600000;
 for(const [day,hours] of [['2026-03-29',23],['2026-10-25',25]]){const a=daySegments(state,day);assert.equal(a.end-a.start,hours*hour);}
 const day='2026-10-25',start=daySegments(state,day).start;
 state.entries=[{id:'a',start:start-hour,end:start+2*hour},{id:'b',start:start+hour,end:start+3*hour}];
 state.collections.classifications=[{id:'a',kind:'single',clusterIds:['x']},{id:'b',kind:'mixed',clusterIds:['x','y']}];
 const a=daySegments(state,day,start+4*hour,{start:start+3*hour});
 assert.equal(a.covered,4*hour);assert.deepEqual(a.parts.map(p=>p.kind),['cluster','overlap','mixed','running','gap']);
 state.collections.clusters=[{id:'x',parentId:'parent'},{id:'y',parentId:'parent'},{id:'parent'}];
 const profile=clusterProfile(state,'parent');
 assert.equal(profile.ms,2*hour);assert.deepEqual(profile.ids,['a','b']);
 assert.deepEqual(a.parts.filter(p=>p.clusterId).map(p=>p.to-p.from),[hour]);
});


test('wspólny słownik, odmowa i eksport z pustą kolekcją przypisań',async()=>{
 const {state}=await aiFixture();
 const {request,batch}=await makeRequest(state,-1);state.collections.ai=[batch];
 assert.equal(request.mode,'dictionary');
 const text=JSON.stringify({format:'cluster-proposal/v1',batchId:batch.id,dictionary:[{id:'x',name:'X',color:'#112233'},{id:'y',name:'Y',color:'#334455'}],proposals:[]});
 const review=await reviewResponse(state,text);
 const next={...state,collections:applyReview(state,review,new Map([['x','accept'],['y','reject']]))};
 assert.deepEqual(next.collections.clusters.map(c=>c.id),['x']);
 commitGenerations(new Store(),state,next,null);
 const copy=await decodeBackup(encodeBackup(next,100,[]));
 assert.deepEqual(copy.incoming.collections.clusters,next.collections.clusters);
 assert.deepEqual((await makeRequest(next,0)).request.dictionary.map(c=>c.id),['x']);
});

test('start aplikacji: awaria kopii, metryk albo głównego zapisu pozwala ponowić migrację',async()=>{
 const embedded={...event,id:'2'.repeat(32)};
 const raw=JSON.stringify({...v3,events:[embedded]});
 const metrics=JSON.stringify([event],null,2);
 const callbacks={showError(){},clearError(){},onFutureData(){},onBlockedSave(){}};
 const oldStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 try{
  for(const [index,fail] of [checkpointKey,EVENTS_KEY,KEY].entries()){
   const store=new Store([[KEY,raw],[EVENTS_KEY,metrics]]);
   Object.defineProperty(globalThis,'localStorage',{value:store,configurable:true});
   store.fail=k=>k===fail;
   const app=await import('../js/storage.js?failed-start='+index);
   app.initializeStorage(callbacks);
   assert.equal(app.needsMigrationSave,true);
   assert.equal(app.save(),false);
   assert.equal(store.getItem(KEY),raw);
   assert.equal(store.getItem(EVENTS_KEY),metrics);
   assert.equal(app.broken,true);
   assert.equal(app.save(),false);
   const expectedCopy={...v3,events:[event,embedded]};
   assert.deepEqual(JSON.parse(store.getItem(checkpointKey)),fail===checkpointKey?null:expectedCopy);
   assert.equal([...store.keys()].some(key=>key.startsWith('dziennik-interwalow-data:')),false);

   store.fail=null;
   const retry=await import('../js/storage.js?retry='+index);
   retry.initializeStorage(callbacks);
   assert.equal(retry.needsMigrationSave,true);
   assert.equal(retry.save(),true);
   assert.deepEqual(JSON.parse(store.getItem(EVENTS_KEY)),expectedCopy.events);
   assert.deepEqual(JSON.parse(store.getItem(checkpointKey)),expectedCopy);
   const restarted=await import('../js/storage.js?restart='+index);
   restarted.initializeStorage(callbacks);
   assert.equal(restarted.needsMigrationSave,false);
   assert.deepEqual(restarted.state.manifest,[]);
   assert.deepEqual(legacyState(restarted.state),v3);
  }
 }finally{
  if(oldStorage)Object.defineProperty(globalThis,'localStorage',oldStorage);else delete globalThis.localStorage;
 }
});

test('awaria drugiej kolekcji lub konflikt przed publikacją zachowuje poprzednią generację',()=>{
 const db=new Store(),initial=fresh(),original={...initial,collections:{clusters:[newCluster('original')]}};
 const raw=commitGenerations(db,initial,original,null);
 const previous=hydrate(db,JSON.parse(raw));
 const next={...previous,collections:{
  clusters:[newCluster('new')],
  ai:[{id:'batch',revisionId:'batch-r1',status:'exported',decided:[],sources:[]}],
 }};
 const snapshot=[...db];
 db.fail=k=>k.startsWith('dziennik-interwalow-data:ai:');
 assert.throws(()=>commitGenerations(db,previous,next,raw),/quota/);
 assert.deepEqual([...db],snapshot);
 assert.deepEqual(hydrate(db,JSON.parse(db.getItem(KEY))),previous);

 const competing=JSON.stringify({...JSON.parse(raw),revision:'other-tab'});
 db.fail=k=>{
  if(k.startsWith('dziennik-interwalow-data:ai:'))db.set(KEY,competing);
  return false;
 };
 assert.throws(()=>commitGenerations(db,previous,next,raw),/zmienił się/);
 assert.deepEqual([...db],snapshot.map(([key,value])=>[key,key===KEY?competing:value]));
 db.fail=null;
 const saved=commitGenerations(db,previous,next,competing);
 assert.deepEqual(hydrate(db,JSON.parse(saved)),next);
});

test('stare formaty i ponowny import przy otwartym pomiarze',async()=>{
 for(const version of [1,2,3]){
  const old={...v3,version,session:{start:10,end:null},current:{start:20},editor:v3.entries[0].id};
  delete old.schemaVersion;
  if(version===1)old.entries=old.entries.map(({tag,...entry})=>entry);
  if(version===3)old.events=[event];
  const packet=await decodeBackup(JSON.stringify(old));
  const result=resolveImport(fresh(),packet,new Map(),{recover:true});
  assert.deepEqual(result.entries.map(legacyEntry=>legacyEntry.note).sort(),old.entries.map(e=>e.note).sort());
  assert.deepEqual(result.current,old.current);assert.equal(result.editor,old.editor);
  assert.deepEqual(packet.events,version===3?[event]:[]);
  assert.equal(resolveImport(result,packet,new Map()),result);
 }
});

test('migracja zbiera zdarzenia osadzone oraz przechowane oddzielnie',()=>{
 const embedded={...event,id:'2'.repeat(32)};
 const raw=JSON.stringify({...v3,events:[embedded,event]});
 const db=new Store([[KEY,raw],[EVENTS_KEY,JSON.stringify([event])]]);
 const copy=JSON.parse(migrationCopy(db,raw));
 assert.deepEqual(copy.events,[event,embedded]);
 assert.equal(db.getItem(KEY),raw);
});

test('pełna kopia v4 chroni przed wskrzeszeniem wpisu po odtworzeniu',async()=>{
 const source={...fresh(),localTransfer:{deleted:['custom']}};
 const archive=await decodeBackup(encodeBackup(source,100,[]));
 const restored=resolveImport(fresh(),archive,new Map(),{recover:true});
 const {state}=await aiFixture();
 const older=await decodeBackup(JSON.stringify(legacyState(state)));
 assert.equal(importPlan(restored,older).skipped,1);
 assert.equal(resolveImport(restored,older,new Map()).entries.length,0);
 assert.equal(resolveImport(state,archive,new Map()).entries.length,1);
});

test('części wpisu mieszanego, reszta i czas sporny sumują się raz',()=>{
 const state=fresh(),day='2026-11-25',start=daySegments(state,day).start,minute=60000;
 const at=m=>start+m*minute;
 state.entries=[{id:'one',start,end:at(30),revisionId:'r'},{id:'two',start:at(4),end:at(6)}];
 state.collections.clusters=[newCluster('a'),newCluster('b')];
 const row=revise(null,{id:'one',kind:'mixed',origin:'manual',entryRevision:'r',clusterIds:['a','b'],
  segments:[{from:start,to:at(10),clusterId:'a'},{from:at(15),to:at(20),clusterId:'b'}]});
 state.collections.classifications=[row];
 validateCollections(state.collections);
 assert.equal(clusterProfile(state,'a').ms,8*minute);
 assert.equal(clusterProfile(state,'b').ms,5*minute);
 const axis=daySegments(state,day);
 assert.equal(axis.covered,30*minute);
 assert.equal(axis.parts.filter(p=>p.kind==='mixed').reduce((sum,p)=>sum+p.to-p.from,0),15*minute);
 assert.throws(()=>validateCollections({classifications:[{...row,segments:[...row.segments,row.segments[0]]}]}));
 state.collections.classifications=[{...row,origin:'ai',entryRevision:'before-edit'}];
 assert.deepEqual(clusterProfile(state,'a'),{ms:0,ids:[]});
});
