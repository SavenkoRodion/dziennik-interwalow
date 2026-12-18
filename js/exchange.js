import {names,validateCollections} from './collections.js';
import {legacyState,legacyRecord,upgradeEntry,migrateState} from './migration.js';
import {readMetricArray} from './metrics.js';
import {selectEntries} from './analysis-export.js';
import {validTime} from './time.js';

export function encodeBackup(state, at, events){
 const {localTransfer, ...journal}=state;
 const collections=Object.fromEntries(Object.entries(journal.collections??{}).filter(([,rows])=>rows.length));
 const deletedEntries=localTransfer?.deleted??journal.deletedEntries??[];
 return JSON.stringify({...journal,deletedEntries,collections,entries:journal.entries.map(upgradeEntry),lastBackupAt:at,events},null,2);
}

export function encodePartialBackup(state,{range,at,events}){
 const since=state.localTransfer?.analysisCopiedAt??null;
 const selected=selectEntries(state,range,at,since);
 if(!selected.length&&!state.current)return null;
 const ids=new Set(selected.map(entry=>entry.id));
 const sourceCollections=state.collections??{};
 const collections={};
 if(sourceCollections.clusters?.length)collections.clusters=sourceCollections.clusters;
 const clusterIds=new Set((collections.clusters??[]).map(row=>row.id));
 const classifications=(sourceCollections.classifications??[]).filter(row=>ids.has(row.id)&&row.clusterIds.every(id=>clusterIds.has(id)));
 if(classifications.length)collections.classifications=classifications;
 const manifest=names.filter(name=>collections[name]?.length).map(name=>{
  const kept=(state.manifest??[]).find(item=>item.name===name);
  return {name,version:1,key:kept?.key??`dziennik-interwalow-data:${name}:${crypto.randomUUID()}`};
 });
 return JSON.stringify({
  schemaVersion:state.schemaVersion,journalId:state.journalId,revision:state.revision,timeZone:state.timeZone,
  wake:state.wake,filter:state.filter,session:state.session??null,current:state.current??null,editor:null,
  entries:selected.map(upgradeEntry),collections,manifest,deletedEntries:[],
  lastBackupAt:state.lastBackupAt??null,partial:true,exportRange:range,exportedAt:at,events,
 },null,2);
}

export function encodeDecisions(state,at=Date.now()){
 const {clusters=[],classifications=[],ai=[]}=state.collections;
 const collections={clusters,classifications,ai:ai.filter(batch=>batch.status!=='exported')};
 const manifest=state.manifest.filter(({name})=>collections[name]?.length);
 return encodeBackup({format:'cluster-decisions/v1',schemaVersion:4,journalId:state.journalId,revision:state.revision,timeZone:state.timeZone,
  current:null,session:null,editor:null,entries:[],wake:false,filter:'all',manifest,collections},at,[]);
}
export async function decodeBackup(text){
 let backup;
 try{backup=JSON.parse(text);}
 catch(error){
  // Silniki zgłaszają koniec wejścia słownie lub podają pozycję w tekście.
  const position=error.message.match(/ in JSON at position (\d+)/)?.[1];
  const truncated=text.trim() && (/^(?:unexpected end of JSON input|unterminated string|JSON\.parse: (?:unexpected end of data|end of data while|unterminated string)|JSON Parse error: Unexpected EOF)/i.test(error.message)||
   (position!==undefined&&Number(position)===text.length));
  throw Error(truncated
   ?'Kopia jest prawdopodobnie ucięta. Zaimportuj pełny plik z kopią.'
   :'Nieprawidłowa składnia JSON. Sprawdź treść kopii lub wybierz plik.');
 }
 if(backup.format==='journal-recovery/v1'){
  if(!backup.complete||backup.main?.key!=='dziennik-interwalow-v1')throw Error('Niepełna kopia ratunkowa.');
  const main=JSON.parse(backup.main.raw);
  const collections=Object.fromEntries(main.manifest.map(({name,key,version})=>{
   const row=backup.collections.find(r=>r.key===key&&r.name===name&&r.version===version);
   if(typeof row?.raw!=='string')throw Error('Brak kolekcji '+name);
   return [name,JSON.parse(row.raw)];
  }));
  backup={...main,collections};
  if(main.localTransfer?.deleted!==undefined)backup.deletedEntries=main.localTransfer.deleted;
 }
 if('partial' in backup&&!(backup.partial===true&&['day','since'].includes(backup.exportRange)&&
   typeof backup.exportedAt==='number'&&backup.exportedAt>0&&validTime(backup.exportedAt)&&backup.schemaVersion===4&&backup.format!=='cluster-decisions/v1'))
  throw Error('Nieprawidłowy plik częściowej kopii.');
 if(backup.format==='cluster-decisions/v1'&&(backup.schemaVersion!==4||backup.current!==null||backup.session!==null||backup.entries?.length!==0||backup.editor!==null))throw Error('Błędna paczka decyzji.');
 if(backup.schemaVersion===4){
  if(backup.deletedEntries!==undefined&&(!Array.isArray(backup.deletedEntries)||!backup.deletedEntries.every(id=>typeof id==='string'&&id)))throw Error('Błędna lista usuniętych wpisów.');
  validateCollections(backup.collections);
  const dictionary=new Set((backup.collections.clusters??[]).map(row=>row.id));
  if(backup.collections.classifications?.some(row=>row.clusterIds.some(id=>!dictionary.has(id))))throw Error('Przypisanie wskazuje nieznany klaster.');
  if(backup.manifest.some(item=>!Object.hasOwn(backup.collections,item.name))||
    Object.keys(backup.collections).some(name=>!backup.manifest.some(item=>item.name===name)))throw Error('Niekompletna kopia v4.');
 }
 const {localTransfer, ...incoming}=migrateState(backup);
 const events=readMetricArray((backup.schemaVersion??backup.version)>=3 ? backup.events : []);
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical({incoming:backup.schemaVersion===4?incoming:legacyState(incoming),events})));
 const digest=Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
 return {incoming,events,digest,decisionsOnly:backup.format==='cluster-decisions/v1',legacy:backup.schemaVersion!==4};
}

function canonical(value){
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value && typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
 return JSON.stringify(value);
}

export function importPlan(state,{incoming,digest,decisionsOnly}){
 if(decisionsOnly&&incoming.journalId!==state.journalId)throw Error('Decyzje pochodzą z innego dziennika.');
 const local=new Map(state.entries.map(entry=>[entry.id,entry]));
 const deleted=new Set(state.localTransfer?.deleted??[]);
 const repeated=(state.localTransfer?.receipts??[]).includes(digest);
 const added=[], conflicts=[];
 let skipped=0;
 if(!repeated)for(const entry of incoming.entries){
  const current=local.get(entry.id);
  if(deleted.has(entry.id)){skipped++;continue;}
  if(!current)added.push(entry);
  else if(canonical(legacyRecord(current))!==canonical(legacyRecord(entry)))conflicts.push({local:current,incoming:entry});
 }
 const collectionAdds=[],collectionConflicts=[],stale=[];
 if(!repeated)for(const name of names){
  const existing=new Map((state.collections?.[name]??[]).map(row=>[row.id,row]));
  for(const row of incoming.collections?.[name]??[]){
   if(decisionsOnly&&name==='classifications'&&local.get(row.id)?.revisionId!==row.entryRevision){stale.push(row.id);continue;}
   const prior=existing.get(row.id);
   if(!prior||row.previousRevisionId===prior.revisionId&&!(name==='classifications'&&prior.origin==='manual'&&row.origin!=='manual'))collectionAdds.push({name,row});
   else if(canonical(prior)!==canonical(row)&&prior.previousRevisionId!==row.revisionId)
    collectionConflicts.push({name,key:Symbol.for(JSON.stringify([name,row.id])),local:prior,incoming:row});
  }
 }
 return {repeated,added,conflicts,skipped,stale,collectionAdds,collectionConflicts};
}

export function resolveImport(state,packet,choices,{desktop=false,recover=false,at=Date.now()}={}){
 const plan=importPlan(state,packet);
 if(plan.repeated)return state;
 const replacements=new Map();
 for(const conflict of plan.conflicts){
  const id=conflict.local.id, choice=choices.get(id);
  if(!['local','incoming'].includes(choice))throw Error('Wybierz wersję każdego spornego wpisu.');
  if(choice==='incoming')replacements.set(id,conflict.incoming);
 }
 const entries=[...state.entries.map(entry=>replacements.get(entry.id)??entry),...plan.added]
  .sort((a,b)=>b.start-a.start||b.end-a.end||a.id.localeCompare(b.id));
 const localTransfer={...state.localTransfer,receipts:[...(state.localTransfer?.receipts??[]),packet.digest],lastImportAt:at};
 const source=packet.incoming;
 if(desktop&&!packet.decisionsOnly)localTransfer.snapshot={current:source.current,session:source.session,at:source.partial===true?source.exportedAt:source.lastBackupAt};
 const collections={...state.collections};
 const changes=[...plan.collectionAdds];
 for(const conflict of plan.collectionConflicts){
  const side=choices.get(conflict.key);
  if(!['local','incoming'].includes(side))throw Error('Wybierz wersję rekordu '+conflict.name);
  if(side==='incoming')changes.push({name:conflict.name,row:conflict.incoming});
 }
 for(const name of names){
  const updates=changes.filter(change=>change.name===name);
  if(!updates.length)continue;
  const rows=new Map((collections[name]??[]).map(row=>[row.id,row]));
  for(const {row} of updates)rows.set(row.id,row);
  collections[name]=[...rows.values()];
 }
 const next={...state,collections,entries,localTransfer};
 if(!packet.decisionsOnly&&source.partial!==true&&source.deletedEntries?.length){
  // Preserve deletion markers without silently removing a receiving device's own entries.
  const retained=new Set(entries.map(entry=>entry.id));
  localTransfer.deleted=[...new Set([...(localTransfer.deleted??[]),...source.deletedEntries.filter(id=>!retained.has(id))])];
 }
 if(!packet.legacy&&!packet.decisionsOnly&&(!state.entries.length&&!state.session&&!state.manifest.length||
    desktop&&!state.localTransfer?.boundJournal&&!state.manifest.length)){
  next.journalId=source.journalId;localTransfer.boundJournal=source.journalId;
 }
 if(recover){
  if(desktop||state.current||state.entries.length||state.session)throw Error('Pomiar można odtworzyć na pustym telefonie.');
  for(const key of ['session','current','editor','filter','wake','lastBackupAt','timeZone'])next[key]=source[key];
 }
 return next;
}
