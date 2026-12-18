import {setupAnalysis} from './analysis-ui.js';
import {setupTransfer} from './transfer-ui.js';
import {loadDevice} from './device.js';
import {setDesktop,desktop} from './presentation.js';
import {withWriteLock,cleanAfterLoad} from './storage.js';
import {revise} from './collections.js';
import {fresh} from './migration.js';
import {EVENTS_KEY, recordMetric, clearMetrics, discardPendingMetrics,
 localStorageEventMatchesRemoval, noteMetric, beginNoteMetric, updateNoteMetric, finishNoteMetric,
 trackVisibility, hideMetrics} from './metrics.js';
import {$, storageError, clearStorageError, say, edited, span, tick, renderList,
 renderEditor, render, ask, updateEntryRows} from './presentation.js';
import {KEY, state, broken, needsMigrationSave, initializeStorage, save,
 readStorageChange, replaceState, setBroken} from './storage.js';
import {registerUpdates} from './update.js';

let wakeLock = null, wakePending = false;

initializeStorage({
 showError:storageError,
 clearError:clearStorageError,
 onFutureData(){},
 onBlockedSave(){render();syncWake();}
});

let device;
try{
 device=loadDevice(!broken);setDesktop(device.role==='desktop');
}catch(error){setBroken(true);storageError('Nie można odczytać ustawień urządzenia. '+error.message);}
$('dataLink').onclick=()=>{$('backupPanel').open=true;};
$('searchHistory').oninput=()=>renderList();
function onEdit(id,event,handler){
 $(id).addEventListener(event,e=>withWriteLock(()=>{if(!broken&&!desktop)handler(e);}));
}
function boundary(){
 if(!state.current||broken)return;
 const endedAt=performance.now();
 const now=Math.max(Date.now(),state.current.start);
 const id=globalThis.crypto?.randomUUID?.()??now+'-'+Math.random().toString(36).slice(2);
 state.entries.unshift(revise(null,{id,start:state.current.start,end:now,note:'',blocked:false,tag:''}));state.editor=id;
 state.current={start:now};
 save();render(true);syncWake();
 if(!broken)beginNoteMetric(id,endedAt);
}
onEdit('measure','click',()=>{
 if(broken)return;
 if(state.current){boundary();return;}
 const now=Date.now();
 state.session={start:now,end:null};state.current={start:now};
 save();render();syncWake();
});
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
 $('downloadFile').focus({preventScroll:true});
 $('downloadFile').scrollIntoView({block:'nearest'});
});
async function requestPersistentStorage(){
 try{
  if(!navigator.storage?.persist){$('persistenceStatus').textContent='Trwała pamięć: przeglądarka nie obsługuje tej funkcji.';return;}
  const granted=await navigator.storage.persist();
  const persistent=navigator.storage.persisted?await navigator.storage.persisted():granted;
  $('persistenceStatus').textContent=persistent?'Trwała pamięć: tak.':'Trwała pamięć: nie — przeglądarka nie przyznała ochrony. Regularnie kopiuj dane.';
 }catch(e){$('persistenceStatus').textContent='Trwała pamięć: nie udało się sprawdzić ani uzyskać ochrony. Dane nadal zapisują się w localStorage.';}
}
const closeReview=setupTransfer(()=>{
 finishNoteMetric('replaced');
 render();syncWake();
});
onEdit('delete','click',()=>{const e=edited();if(!e)return;ask('Usunąć ten wpis?',span(e)+'\nNotatka zostanie usunięta. Pomiar trwającego interwału będzie kontynuowany.','Usuń wpis',()=>withWriteLock(()=>{if(edited()!==e||broken||desktop)return;finishNoteMetric('replaced');recordMetric('action','delete');state.localTransfer??={};(state.localTransfer.deleted??=[]).push(e.id);state.entries=state.entries.filter(x=>x.id!==e.id);state.editor=null;save();render();say('Wpis usunięty.');}));});
$('clear').addEventListener('click',()=>ask('Wyczyścić wszystko?','Krok 1 z 2. Usuniesz wszystkie interwały i notatki. Najpierw możesz anulować i pobrać dane.','Dalej',()=>ask('Ostateczne potwierdzenie','Krok 2 z 2. Tego usunięcia nie można cofnąć.','Tak, usuń wszystko',()=>withWriteLock(()=>{
 const empty=fresh();
 if(!save(empty,true))return;
 clearMetrics();
 replaceState(empty);setBroken(false);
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
  setBroken(false);clearStorageError();
  if(noteMetric?.entryId!==state.editor)finishNoteMetric('replaced');
  render();syncWake();say('Wczytano zmianę z drugiej karty. Używaj jednej karty do pomiaru.');
 }catch(e){setBroken(true);render();storageError('Dane zmieniły się w innej karcie i nie można ich odczytać. Otwórz stronę ponownie.');}
});
document.addEventListener('visibilitychange',trackVisibility);
window.addEventListener('pagehide',hideMetrics);
window.addEventListener('pageshow',trackVisibility);
if(needsMigrationSave)withWriteLock(()=>save());else cleanAfterLoad();
trackVisibility();
render();syncWake();requestPersistentStorage();if(!desktop)setInterval(tick,500);

setupAnalysis();
registerUpdates();
