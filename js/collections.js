import {KEY} from './recovery.js';

const prefix='dziennik-interwalow-data:';
export const names=['clusters','classifications','ai'];
export const checkpointKey='dziennik-interwalow-before-v4';
export function validateManifest(manifest){
 if(!Array.isArray(manifest))throw Error('Brak manifestu.');
 const seen=new Set();
 for(const item of manifest){
  if(!item||!names.includes(item.name)||item.version!==1||seen.has(item.name)||
     typeof item.key!=='string'||!item.key.startsWith(prefix+item.name+':'))throw Error('Nieobsługiwana wersja lub klucz kolekcji.');
  seen.add(item.name);
 }
}
const isText=value=>typeof value==='string'&&value.length>0;
function validAssignment(row){
 const ids=row.clusterIds;
 if(!Array.isArray(ids)||!ids.every(isText)||new Set(ids).size!==ids.length)return false;
 if(!isText(row.entryRevision)||!['manual','ai'].includes(row.origin))return false;
 if(row.segments!==undefined){
  if(row.kind!=='mixed'||!Array.isArray(row.segments))return false;
  let end=-Infinity;
  for(const part of row.segments){
   if(!part||!ids.includes(part.clusterId)||!Number.isSafeInteger(part.from)||!Number.isSafeInteger(part.to)||
      part.from<end||part.to<=part.from)return false;
   end=part.to;
  }
 }
 return row.kind==='single'?ids.length===1:row.kind==='mixed'?ids.length>=2:row.kind==='unknown'&&ids.length===0;
}
function validBatch(row){
 if(!['exported','reviewed','undone'].includes(row.status)||!Array.isArray(row.decided)||!row.decided.every(isText))return false;
 if(!Array.isArray(row.sources)||!row.sources.every(ref=>ref&&isText(ref.entryId)&&/^[0-9a-f]{64}$/.test(ref.sourceHash)))return false;
 return row.undo===undefined||Array.isArray(row.undo)&&row.undo.every(change=>
  change&&isText(change.id)&&isText(change.revisionId)&&(change.before===null||change.before?.id===change.id&&validAssignment(change.before)));
}
function validateTree(rows){
 const parents=new Map(rows.map(row=>[row.id,row.parentId??null])),done=new Set();
 for(const row of rows){
  let id=row.id;const path=new Set();
  while(id!==null&&!done.has(id)){
   if(path.has(id)||!parents.has(id))throw Error('Błędny klaster nadrzędny lub cykl.');
   path.add(id);id=parents.get(id);
  }
  for(const ancestor of path)done.add(ancestor);
 }
}
export function validateCollections(collections){
 if(!collections||typeof collections!=='object'||Array.isArray(collections))throw Error('Brak kolekcji.');
 for(const [name,rows] of Object.entries(collections)){
  if(!names.includes(name)||!Array.isArray(rows))throw Error('Nieznana kolekcja.');
  const ids=new Set();
  for(const row of rows){
   if(!row||typeof row.id!=='string'||!row.id||ids.has(row.id)||typeof row.revisionId!=='string'||!row.revisionId)throw Error('Błędny rekord w '+name);
   ids.add(row.id);
   if(name==='clusters'&&(typeof row.name!=='string'||!row.name.trim()||!/^#[0-9a-f]{6}$/i.test(row.color)))throw Error('Błędny klaster.');
   if(name==='classifications'&&!validAssignment(row))throw Error('Błędne przypisanie.');
   if(name==='ai'&&!validBatch(row))throw Error('Błędna partia.');
   if(name==='clusters'&&row.aliases!==undefined&&(!Array.isArray(row.aliases)||!row.aliases.every(isText)))throw Error('Błędne aliasy klastra.');
  }
  if(name==='clusters')validateTree(rows);
 }
 return collections;
}
export function hydrate(storage,main){
 validateManifest(main.manifest);
 const collections={};
 for(const {name,key} of main.manifest){
  const raw=storage.getItem(key);
  if(raw===null)throw Error('Brakuje kolekcji '+name);
  collections[name]=JSON.parse(raw);
 }
 return {...main,collections:validateCollections(collections)};
}

// Publish the root only after every new generation is available.
export function commitGenerations(storage,previous,next,expected){
 if(storage.getItem(KEY)!==expected)throw Error('Dziennik zmienił się podczas zapisu.');
 const {collections={},...root}=next,manifest=[],written=[];
 try{
  for(const name of names){
   const rows=collections[name];
   if(!rows?.length)continue;
   const old=previous.manifest.find(item=>item.name===name);
   if(old&&previous.collections[name]===rows){manifest.push(old);continue;}
   validateCollections({[name]:rows});
   const key=prefix+name+':'+crypto.randomUUID();
   storage.setItem(key,JSON.stringify(rows));written.push(key);manifest.push({name,version:1,key});
  }
  root.revision=crypto.randomUUID();root.manifest=manifest;
  const raw=JSON.stringify(root);
  if(storage.getItem(KEY)!==expected)throw Error('Dziennik zmienił się podczas zapisu.');
  storage.setItem(KEY,raw);
  Object.assign(next,{manifest,revision:root.revision});
  return raw;
 }catch(error){for(const key of written)storage.removeItem(key);throw error;}
}
export function cleanGenerations(storage,manifest){
 const active=new Set(manifest.map(item=>item.key));
 for(let i=storage.length-1;i>=0;i--){
  const key=storage.key(i);
  if(key?.startsWith(prefix)&&!active.has(key))storage.removeItem(key);
 }
}
export function revise(old,fields){
 const next={...old,...fields,previousRevisionId:old?.revisionId??null,revisionId:crypto.randomUUID(),updatedAt:Date.now()};
 for(const key of Object.keys(fields))if(fields[key]===undefined)delete next[key];
 return next;
}
export function currentAssignment(row,entry){
 return row && entry && (row.origin==='manual'||row.entryRevision===entry.revisionId)?row:null;
}

