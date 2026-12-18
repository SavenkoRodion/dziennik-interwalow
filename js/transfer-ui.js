import {encodeBackup,encodePartialBackup,decodeBackup,importPlan,resolveImport} from './exchange.js';
import {captureRecovery} from './recovery.js';
import {state,broken,futureData,save,replaceState,withWriteLock} from './storage.js';
import {metricSnapshot,rawMetricSnapshot,readMetricArray,recordMetric,queueImportedMetrics} from './metrics.js';
import {$,desktop,span,render,renderBackupReminder} from './presentation.js';

function journalForExport(){
 const snapshot=desktop&&state.localTransfer?.snapshot;
 return snapshot?{...state,current:snapshot.current,session:snapshot.session,editor:null}:state;
}
export function backupText(at=Date.now(),{includeLogs=false}={}){
 if(futureData?.legacy){
  const old=JSON.parse(futureData.raw);
  const events=new Map([...readMetricArray(old.events),...rawMetricSnapshot()].map(event=>[event.id,event]));
  return {text:JSON.stringify({...old,events:[...events.values()]},null,2),warning:''};
 }
 if(futureData){
  const archive=captureRecovery(localStorage);
  return {text:JSON.stringify(archive,null,2),warning:archive.issues.join(' ')};
 }
 return {text:encodeBackup(journalForExport(),at,includeLogs?metricSnapshot():[]),warning:''};
}
export function download(file){
 const link=document.createElement('a');
 link.href=URL.createObjectURL(file);link.download=file.name;
 link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
function backupFile(text,label){
 return new File([text],label+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json',{type:'application/json'});
}
export function jsonFile(text,label){
 return backupFile(text,label);
}
export function setupTransfer(onImported){
 let packet=null,baseline=null,session=null,sessionBaseline=null,readId=0,pending=null;
 const choices=new Map();
 const status=message=>{$('importStatus').textContent=message;};
 function clearEmergency(){
  pending=null;$('backupJson').value='';$('backupSaved').hidden=true;$('manualBackup').open=false;
 }
 function updateRangeHint(){
  const range=$('exportRange').value;
  const marker=state.localTransfer?.analysisCopiedAt??null;
  $('exportRangeHint').textContent=range==='all'
   ?'Ten plik odtwarza cały dziennik. Udana pełna kopia usuwa przypomnienie o zaległej kopii.'
   :range==='since'&&marker===null
    ?'Brak daty ostatniego częściowego pobrania: zostanie pobrana cała historia jako pełna kopia.'
    :'Zostanie pobrany tylko wybrany zakres. To nie jest pełna kopia i nie usuwa przypomnienia o zaległej kopii.';
 }
 function partialNote(incoming){
  if(incoming.partial!==true)return '';
  const range=incoming.exportRange==='day'?'ostatni dzień z nocą':'od ostatniego częściowego pobrania';
  const emptyRecipient=!state.entries.length&&!state.current;
  return ` Plik jest częściowy (zakres: ${range}).`+(emptyRecipient?' Po imporcie dziennik będzie zawierał tylko zakres z tego pliku.':'');
 }
 function closeReview(){
  ++readId;packet=null;choices.clear();$('review').hidden=true;$('differences').replaceChildren();clearEmergency();
 }
 function openReview(data){
  packet=data;baseline=JSON.stringify(state);choices.clear();
  const plan=importPlan(state,packet);
  const allConflicts=[...plan.conflicts,...plan.collectionConflicts];
  $('review').hidden=false;
  $('reviewSummary').textContent=plan.repeated?'Ten plik został już przyjęty.':
   'W pliku: '+data.incoming.entries.length+' · nowe: '+plan.added.length+' · zmiany w kolekcjach: '+plan.collectionAdds.length+' · konflikty: '+allConflicts.length+' · wcześniej usunięte: '+plan.skipped+(plan.stale.length?' · nieaktualne decyzje pominięte: '+plan.stale.join(', '):'')
   +partialNote(data.incoming);
  $('recover').checked=false;
  $('recoverLabel').hidden=desktop||packet.decisionsOnly||packet.incoming.partial===true||plan.repeated||!!state.entries.length||!!state.session;
  $('sessionOpen').hidden=!desktop||packet.decisionsOnly;
  $('persistImport').disabled=plan.repeated||allConflicts.length>0;
  $('differences').replaceChildren();
  if(packet.decisionsOnly&&!plan.repeated){
   const dictionary=new Map((data.incoming.collections.clusters??[]).map(row=>[row.id,row.name]));
   const entries=new Map(state.entries.map(entry=>[entry.id,entry.note]));
   for(const {name,row} of plan.collectionAdds){
    if(name!=='classifications')continue;
    const detail=document.createElement('p');
    detail.textContent=(entries.get(row.id)||row.id)+' → '+(row.clusterIds.map(id=>dictionary.get(id)??id).join(' + ')||'Bez przypisania');
    $('differences').append(detail);
   }
  }
  for(const [index,conflict] of allConflicts.entries()){
   const group=document.createElement('fieldset'),legend=document.createElement('legend');
   legend.textContent=(conflict.name??'Wpis')+' · '+conflict.local.id;group.append(legend);
   for(const [side,title] of [['local','Na urządzeniu'],['incoming','Z pliku']]){
    const label=document.createElement('label'),radio=document.createElement('input'),detail=document.createElement('pre');
    radio.type='radio';radio.name='difference-'+index;
    radio.onchange=()=>{choices.set(conflict.key??conflict.local.id,side);$('persistImport').disabled=choices.size!==allConflicts.length;};
    const entry=conflict[side];
    detail.textContent=conflict.name?JSON.stringify(entry,null,2):[span(entry),entry.note||'Bez notatki','Tag: '+(entry.tag||'brak'),'Blokada: '+(entry.blocked?'tak':'nie')].join('\n');
    const extra=Object.entries(entry).filter(([key])=>!['id','start','end','tag','note','blocked'].includes(key));
    if(!conflict.name&&extra.length)detail.textContent+='\n'+JSON.stringify(Object.fromEntries(extra));
    detail.title=JSON.stringify(entry);
    label.append(radio,title,detail);group.append(label);
   }
   $('differences').append(group);
  }
  $('reviewTitle').focus();
 }
 async function preview(read){
  if(broken)return;
  closeReview();const id=readId;
  $('backupPanel').open=$('restorePanel').open=true;
  try{
   const data=await decodeBackup(await read());
   if(id!==readId||broken)return;
   status('');openReview(data);
  }catch(error){if(id===readId)status('Nie można otworzyć kopii. '+error.message);}
 }
 $('importFile').onchange=event=>{
  const file=event.target.files[0];event.target.value='';
  if(file)preview(()=>file.text());
 };
 $('importBackup').onclick=()=>preview(()=>$('importJson').value);
 window.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('Files'))event.preventDefault();});
 window.addEventListener('drop',event=>{
  if(!event.dataTransfer.files.length)return;
  event.preventDefault();if($('sessionView').open)return;
  const file=event.dataTransfer.files[0];preview(()=>file.text());
 });
 $('cancelReview').onclick=()=>{closeReview();status('Anulowano import.');};
 $('persistImport').onclick=()=>withWriteLock(()=>{
  if(broken||!packet)return;
  if(JSON.stringify(state)!==baseline){
   status('Dane zmieniły się. Sprawdź ponownie podgląd.');openReview(packet);return;
  }
  try{
   const next=resolveImport(state,packet,choices,{desktop,recover:!$('recoverLabel').hidden&&$('recover').checked});
   if(next===state)return;
   if(!save(next)){status('Nie udało się zatwierdzić importu.');return;}
   replaceState(next);queueImportedMetrics(packet.events);closeReview();onImported();status('Zapisano import.');
  }catch(error){status(error.message);}
 });
 $('sessionOpen').onclick=()=>{
  if(!packet||broken)return;
  sessionBaseline=baseline;
  session={...packet,incoming:{...packet.incoming,entries:[...packet.incoming.entries]}};
  const alternatives=new Map(importPlan(state,packet).conflicts.map(pair=>[pair.local.id,pair]));
  $('sessionEntries').replaceChildren();
  for(const [index,entry] of session.incoming.entries.entries()){
   const card=document.createElement('article'),note=document.createElement('p');
   card.className='entry';card.append(span(entry));note.className='entry-note';
   const pair=alternatives.get(entry.id);
   const display=version=>{
    session.incoming.entries[index]=version;
    card.firstChild.textContent=span(version);
    note.textContent=[version.note,version.tag].filter(Boolean).join(' · ');
   };
   display(pair&&choices.get(entry.id)==='local'?pair.local:entry);
   card.append(note);
   if(pair){
    const select=document.createElement('select');
    select.setAttribute('aria-label','Wersja wpisu '+entry.id);
    select.add(new Option('Z pliku','incoming'));select.add(new Option('Na urządzeniu','local'));
    select.value=choices.get(entry.id)??'incoming';
    select.onchange=()=>{display(pair[select.value]);choices.set(entry.id,select.value);};
    card.append(select);
   }
   $('sessionEntries').append(card);
  }
  $('sessionSummary').textContent='Wpisy z pliku: '+session.incoming.entries.length+
   (session.incoming.current?' · pomiar w chwili eksportu był aktywny.':'.')+partialNote(session.incoming);
  $('sessionView').showModal();
 };
 $('sessionView').addEventListener('close',()=>{session=null;$('sessionEntries').replaceChildren();});
 $('sessionClose').onclick=()=>{$('sessionView').close();closeReview();status('Zamknięto sesję.');};
 $('sessionView').addEventListener('cancel',closeReview);
 $('sessionPersist').onclick=()=>{const preserved=new Map(choices);
  $('sessionView').close();openReview(packet);
  if(JSON.stringify(state)===sessionBaseline){
   for(const [index,pair] of importPlan(state,packet).conflicts.entries()){
    const side=preserved.get(pair.local.id);
    if(side)document.getElementsByName('difference-'+index)[side==='local'?0:1].click();
   }
  }};
 $('sessionExport').onclick=()=>download(backupFile(encodeBackup(session.incoming,session.incoming.lastBackupAt,session.events),'sesja'));
 function setMarker(range,at){
  if(range==='all')state.lastBackupAt=Math.max(state.lastBackupAt??0,at);
  else state.localTransfer={...state.localTransfer,analysisCopiedAt:Math.max(state.localTransfer?.analysisCopiedAt??0,at)};
 }
 function markerValue(range){
  return range==='all'?(state.lastBackupAt??null):(state.localTransfer?.analysisCopiedAt??null);
 }
 function restoreMarker(range,value){
  if(range==='all')state.lastBackupAt=value;
  else state.localTransfer={...state.localTransfer,analysisCopiedAt:value};
 }
 async function exportJson(){
  try{
   if(broken&&!futureData)return;
   if(!broken)recordMetric('action','copy');
   const at=Date.now(),source=state;
   const includeLogs=$('exportLogs').checked;
   const events=includeLogs?metricSnapshot():[];
   let text,warning='',label,effectiveRange='all';
   if(futureData){
    ({text,warning}=backupText(at));
    label=warning?'ratunkowa-niepelna':'ratunkowa';
   }else{
    const range=$('exportRange').value;
    const marker=source.localTransfer?.analysisCopiedAt??null;
    effectiveRange=range==='since'&&marker===null?'all':range;
    const journal=journalForExport();
    if(effectiveRange==='all'){
     text=encodeBackup(journal,at,events);label='dziennik';
    }else{
     text=encodePartialBackup(journal,{range:effectiveRange,at,events});
     label=effectiveRange==='day'?'dziennik-czesciowy-dzien':'dziennik-czesciowy-od';
    }
    if(text===null){
     clearEmergency();
     $('backupStatus').textContent='Brak wpisów w wybranym zakresie. Nic nie pobrano.';
     return;
    }
   }
   const file=backupFile(text,label);
   $('backupStatus').textContent='';
   download(file);
   $('backupJson').value=text;
   if(futureData){
    pending=null;$('backupSaved').hidden=true;
    $('backupStatus').textContent=[warning&&'Kopia niepełna.',warning,`Pobrano ${file.name}.`].filter(Boolean).join(' ');
    return;
   }
   pending={at,effectiveRange,sourceState:source};
   $('backupSaved').hidden=false;
   const previous=markerValue(effectiveRange);
   let executed=false,saved=false;
   await withWriteLock(()=>{
    executed=true;
    if(state!==source||broken)return;
    setMarker(effectiveRange,at);
    saved=save();
    if(!saved)restoreMarker(effectiveRange,previous);
   });
   if(executed&&saved){
    $('backupStatus').textContent=`Pobrano ${file.name}.`+(effectiveRange==='all'?'':' To nie jest pełna kopia.');
    render();updateRangeHint();
   }else{
    $('backupStatus').textContent=`Plik ${file.name} został utworzony, ale nie udało się zapisać daty kopii.`;
    renderBackupReminder();
   }
  }catch(error){
   $('backupStatus').textContent='Eksport nie powiódł się. '+error.message;
  }
 }
 $('downloadFile').onclick=exportJson;
 $('backupSaved').onclick=async()=>{
  const current=pending;if(!current)return;
  let executed=false,saved=false,previous=null;
  await withWriteLock(()=>{
   executed=true;
   if(state!==current.sourceState||broken)return;
   previous=markerValue(current.effectiveRange);
   setMarker(current.effectiveRange,current.at);
   saved=save();
   if(!saved)restoreMarker(current.effectiveRange,previous);
  });
  if(executed&&saved){
   clearEmergency();
   $('backupStatus').textContent='Zapisanie kopii potwierdzone.';
   render();updateRangeHint();
  }else if(state!==current.sourceState){
   clearEmergency();
   $('backupStatus').textContent='Dane zmieniły się od pobrania kopii. Pobierz kopię ponownie, a potem potwierdź jej zapisanie.';
   renderBackupReminder();
  }else{
   $('backupStatus').textContent='Nie udało się zapisać daty kopii.';
   renderBackupReminder();
  }
 };
 $('exportRange').onchange=()=>{clearEmergency();updateRangeHint();};
 $('exportLogs').onchange=()=>clearEmergency();
 $('exportRange').value='all';
 updateRangeHint();
 return closeReview;
}
