import {setupAnalysis} from './analysis-ui.js';
import {analysisText} from './analysis-export.js';
import {setupTransfer,backupText} from './transfer-ui.js';
import {loadDevice,changeRole} from './device.js';
import {setDesktop,desktop} from './presentation.js';
import {withWriteLock,cleanAfterLoad} from './storage.js';
import {revise} from './collections.js';
import {fresh} from './migration.js';
import {EVENTS_KEY, recordMetric, clearMetrics, discardPendingMetrics,
 localStorageEventMatchesRemoval, noteMetric, beginNoteMetric, updateNoteMetric, finishNoteMetric,
 trackVisibility, hideMetrics} from './metrics.js';
import {$, storageError, clearStorageError, say, edited, span, tick, renderList,
 renderEditor, render, renderBackupReminder, ask, updateEntryRows} from './presentation.js';
import {KEY, state, broken, needsMigrationSave, futureData, initializeStorage, save,
 readStorageChange, replaceState, setBroken} from './storage.js';
import {registerUpdates} from './update.js';

let wakeLock = null, wakePending = false, pendingBackupAt = null;

initializeStorage({
 showError:storageError,
 clearError:clearStorageError,
 onFutureData(){pendingBackupAt=null;$('backupSaved').hidden=true;},
 onBlockedSave(){render();syncWake();}
});

let device;
try{
 device=loadDevice(!broken);setDesktop(device.role==='desktop');$('role').value=device.role;
}catch(error){setBroken(true);storageError('Nie można odczytać ustawień urządzenia. '+error.message);}
$('role').onchange=()=>withWriteLock(()=>{
 if(broken)return;
 if(state.current&&!desktop){$('role').value=device.role;say('Zatrzymaj pomiar przed zmianą trybu.');return;}
 changeRole(device,$('role').value);
});
$('dataLink').onclick=()=>{$('backupPanel').open=true;};
$('searchHistory').oninput=()=>renderList();
function onEdit(id,event,handler){
 $(id).addEventListener(event,e=>withWriteLock(()=>{if(!broken&&!desktop)handler(e);}));
}
function boundary(keepRunning){
 if(!state.current||broken)return;
 const endedAt=performance.now();
 const now=Math.max(Date.now(),state.current.start);
 const id=globalThis.crypto?.randomUUID?.()??now+'-'+Math.random().toString(36).slice(2);
 state.entries.unshift(revise(null,{id,start:state.current.start,end:now,note:'',blocked:false,tag:''}));state.editor=id;
 state.current=keepRunning?{start:now}:null;if(!keepRunning)state.session.end=now;
 save();render(true);syncWake();
 if(!broken)beginNoteMetric(id,endedAt);
}
onEdit('measure','click',()=>{
 if(broken)return;
 if(state.current){boundary(true);return;}
 const now=Date.now();
 state.session={start:now,end:null};state.current={start:now};
 save();render();syncWake();
});
onEdit('stop','click',()=>{if(state.current&&!broken){boundary(false);recordMetric('action','stop');}});
// Tekst i wpis odczytujemy w chwili pisania: zapis czeka na blokadę, a w tym czasie
// zakończenie interwału może już podmienić edytor na nowy, pusty wpis.
$('note').addEventListener('input',()=>{
 const id=state.editor,value=$('note').value,inputAt=performance.now();
 withWriteLock(()=>{
  if(broken||desktop)return;
  const e=state.entries.find(entry=>entry.id===id);if(!e)return;
  Object.assign(e,revise(e,{note:value}));save();
  if(!broken)updateNoteMetric(e.id,e.note,inputAt);
  updateEntryRows(e);
 });
});
onEdit('blocked','change',()=>{const e=edited();if(!e||broken)return;Object.assign(e,revise(e,{blocked:$('blocked').checked}));save();renderList();});
onEdit('done','click',()=>{
 if(broken)return;
 finishNoteMetric('done');
 state.editor=null;save();renderEditor();renderList();
 $('measure').focus({preventScroll:true});
});
onEdit('entries','click',event=>{
 const b=event.target.closest('button[data-id]');if(!b||broken)return;
 finishNoteMetric('replaced');
 recordMetric('action','edit');
 state.editor=b.dataset.id;save();renderList();renderEditor(true);
});
$('backupReminder').addEventListener('click',event=>{
 event.preventDefault();
 $('backupPanel').open=true;
 $('backup').focus({preventScroll:true});
 $('backup').scrollIntoView({block:'nearest'});
});
async function requestPersistentStorage(){
 try{
  if(!navigator.storage?.persist){$('persistenceStatus').textContent='Trwała pamięć: przeglądarka nie obsługuje tej funkcji.';return;}
  const granted=await navigator.storage.persist();
  const persistent=navigator.storage.persisted?await navigator.storage.persisted():granted;
  $('persistenceStatus').textContent=persistent?'Trwała pamięć: tak.':'Trwała pamięć: nie — przeglądarka nie przyznała ochrony. Regularnie kopiuj dane.';
 }catch(e){$('persistenceStatus').textContent='Trwała pamięć: nie udało się sprawdzić ani uzyskać ochrony. Dane nadal zapisują się w localStorage.';}
}
function selectBackup(){
 $('backupPanel').open=true;$('manualBackup').hidden=false;
 const field=$('backupJson');field.focus();field.select();field.setSelectionRange(0,field.value.length);
}
function markBackupSaved(at){state.lastBackupAt=Math.max(state.lastBackupAt??0,at);save();renderBackupReminder();}
async function copyBackup(){
 const status=$('backupStatus');
 $('manualBackup').hidden=true;
 if(!broken)recordMetric('action','copy');
 if(futureData){
  let archive;
  try{archive=backupText();}catch(error){status.textContent=error.message;return;}
  $('backupJson').value=archive.text;
  try{await navigator.clipboard.writeText($('backupJson').value);status.textContent='Dane skopiowane. Zachowaj kopię poza aplikacją.';}
  catch(e){selectBackup();status.textContent='Skopiuj ręcznie zaznaczoną kopię.';}
  if(archive.warning)status.textContent+=' Kopia niepełna. '+archive.warning;
  return;
 }
 if(broken)return;
 const at=Date.now(),source=state;
 // Data w kopii opisuje wykonanie tej kopii. Lokalnie uznajemy ją za zapisaną
 // dopiero po sukcesie schowka lub ręcznym potwierdzeniu użytkownika.
 $('backupJson').value=backupText(at).text;pendingBackupAt=at;
 $('backupSaved').hidden=true;
 try{
  await navigator.clipboard.writeText($('backupJson').value);
  // Nie oznaczaj innego stanu, np. wyczyszczonego podczas oczekiwania na schowek.
  await withWriteLock(()=>{if(state===source){markBackupSaved(at);pendingBackupAt=null;}});
  status.textContent='Dane skopiowane. Zachowaj kopię poza aplikacją.';
 }catch(e){
  recordMetric('error','clipboard');
  if(state===source){$('backupSaved').hidden=false;selectBackup();}
  status.textContent='Skopiuj zaznaczony tekst i potwierdź zapisanie kopii.';
 }
}
$('backup').addEventListener('click',copyBackup);
// Kopia do analizy: zakres liczony z całych wpisów, znacznik ostatniego kopiowania zostaje na tym urządzeniu.
$('analysisCopy').addEventListener('click',async()=>{
 const status=$('analysisCopyStatus'),field=$('analysisCopyText');
 field.hidden=true;
 if(broken)return;
 const range=$('exportRange').value,now=Date.now(),since=state.localTransfer?.analysisCopiedAt??null;
 const {text,count}=analysisText(state,{range,now,since});
 if(!count){status.textContent=range==='since'?'Brak nowych wpisów od ostatniego kopiowania do analizy.':'Brak wpisów do skopiowania.';return;}
 try{
  await navigator.clipboard.writeText(text);
  await withWriteLock(()=>{
   if(broken)return;
   state.localTransfer={...state.localTransfer,analysisCopiedAt:Math.max(state.localTransfer?.analysisCopiedAt??0,now)};
   save();
  });
  status.textContent=`Skopiowano wpisy do analizy: ${count}.`;
 }catch(error){
  field.value=text;field.hidden=false;field.focus();field.select();
  status.textContent='Skopiuj zaznaczony tekst ręcznie.';
 }
});
$('backupSaved').addEventListener('click',()=>withWriteLock(()=>{if(pendingBackupAt===null)return;markBackupSaved(pendingBackupAt);pendingBackupAt=null;$('backupSaved').hidden=true;$('manualBackup').hidden=true;$('backupStatus').textContent='Zapisanie kopii potwierdzone.';}));
const closeReview=setupTransfer(()=>{
 finishNoteMetric('replaced');pendingBackupAt=null;$('backupSaved').hidden=true;$('manualBackup').hidden=true;
 render();syncWake();
});
onEdit('delete','click',()=>{const e=edited();if(!e)return;ask('Usunąć ten wpis?',span(e)+'\nNotatka zostanie usunięta. Pomiar trwającego interwału będzie kontynuowany.','Usuń wpis',()=>withWriteLock(()=>{if(edited()!==e||broken||desktop)return;finishNoteMetric('replaced');recordMetric('action','delete');state.localTransfer??={};(state.localTransfer.deleted??=[]).push(e.id);state.entries=state.entries.filter(x=>x.id!==e.id);state.editor=null;save();render();say('Wpis usunięty.');}));});
$('clear').addEventListener('click',()=>ask('Wyczyścić wszystko?','Krok 1 z 2. Usuniesz wszystkie interwały i notatki oraz zatrzymasz pomiar. Najpierw możesz anulować i skopiować dane.','Dalej',()=>ask('Ostateczne potwierdzenie','Krok 2 z 2. Tego usunięcia nie można cofnąć.','Tak, usuń wszystko',()=>withWriteLock(()=>{
 const empty=fresh();
 if(!save(empty,true))return;
 clearMetrics();
 replaceState(empty);setBroken(false);pendingBackupAt=null;$('backupSaved').hidden=true;$('manualBackup').hidden=true;
 render();syncWake();$('backupStatus').textContent='Wszystkie dane wyczyszczone.';closeReview();
}))));
async function syncWake(){
 if(!('wakeLock' in navigator))return;
 if(desktop||!state.wake||!state.current||document.visibilityState!=='visible'){
  if(wakeLock){const old=wakeLock;wakeLock=null;try{await old.release();}catch(e){}}
  return;
 }
 if(wakeLock||wakePending)return;wakePending=true;
 try{const lock=await navigator.wakeLock.request('screen');wakeLock=lock;lock.addEventListener('release',()=>{if(wakeLock===lock)wakeLock=null;});}
 catch(e){}
 finally{wakePending=false;if(wakeLock&&(!state.wake||!state.current||document.visibilityState!=='visible'))syncWake();}
}
document.addEventListener('visibilitychange',()=>{
 if(document.visibilityState==='visible' && state.current)renderList();
 tick();syncWake();
});
window.addEventListener('pageshow',event=>{if(event.persisted && state.current)renderList();tick();syncWake();});
window.addEventListener('storage',event=>{
 if(event.key==='dziennik-interwalow-device-v1'){location.reload();return;}
 if(event.key===EVENTS_KEY||event.key===null){
  if(event.newValue===null&&localStorageEventMatchesRemoval())discardPendingMetrics();
  if(event.key===EVENTS_KEY)return;
 }
 if(event.key!==KEY&&event.key!==null)return;
 try{
  if(!readStorageChange()){render();syncWake();return;}
  pendingBackupAt=null;$('backupSaved').hidden=true;$('manualBackup').hidden=true;setBroken(false);clearStorageError();
  if(noteMetric?.entryId!==state.editor)finishNoteMetric('replaced');
  render();syncWake();say('Wczytano zmianę z drugiej karty. Używaj jednej karty do pomiaru.');
 }catch(e){setBroken(true);render();storageError('Dane zmieniły się w innej karcie i nie można ich odczytać. Otwórz stronę ponownie.');}
});
document.addEventListener('visibilitychange',trackVisibility);
window.addEventListener('pageshow',trackVisibility);
window.addEventListener('pagehide',hideMetrics);
if(needsMigrationSave)withWriteLock(()=>save());else cleanAfterLoad();
trackVisibility();
render();syncWake();requestPersistentStorage();if(!desktop)setInterval(tick,500);

setupAnalysis();
registerUpdates();
