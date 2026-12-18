import {SCHEMA_VERSION, fresh, migrateState} from './migration.js';
import {checkpointKey,hydrate,commitGenerations,cleanGenerations} from './collections.js';
import {EVENTS_KEY, clearMetrics, recordMetric, suspendMetrics, readMetricArray, packLegacyMetrics} from './metrics.js';

// Klucz pozostaje stały; format danych określa schemaVersion.
import {KEY} from './recovery.js';
let loadedRaw=null;
let state = fresh(), broken = false, needsMigrationSave = false;
let effects;

let futureData = null;
function detectFutureData(raw) {
 if(raw===null)return false;
 const parsed=JSON.parse(raw);
 if(!(parsed?.schemaVersion>SCHEMA_VERSION))return false;
 const firstDetection=futureData===null;
 futureData={raw,parsed};
 broken=true;
 suspendMetrics(true);effects.onFutureData();
 if(firstDetection){
  state=fresh();state.filter='all';
 }
 effects.showError('Dane zapisała nowsza wersja dziennika. Zapis jest zablokowany. Możesz użyć „Pobierz JSON” w ustawieniach. Otwórz aktualną wersję aplikacji.');
 return true;
}
function readMain(parsed){
 try{
  const migrated=migrateState(parsed);
  return parsed.schemaVersion===4?hydrate(localStorage,migrated):migrated;
 }catch(error){
  if(parsed.schemaVersion===4){
   futureData={raw:JSON.stringify(parsed)};
   broken=true;suspendMetrics(true);effects.onFutureData();
  }
  throw error;
 }
}
export function cleanAfterLoad(){
 if(!navigator.locks||broken||!loadedRaw||needsMigrationSave)return;
 withWriteLock(()=>{if(!broken)cleanGenerations(localStorage,state.manifest);});
}
export function migrationCopy(storage,raw){
 const old=JSON.parse(raw);
 const eventsRaw=storage.getItem(EVENTS_KEY);
 const stored=eventsRaw===null?[]:readMetricArray(JSON.parse(eventsRaw));
 const embedded=readMetricArray(old.events);
 const events=packLegacyMetrics(embedded.map(event=>({event,imported:true})),stored).events;
 const copy=JSON.stringify({...old,events});
 const checked=migrateState(JSON.parse(copy));
 if(checked.entries.length!==old.entries.length)throw Error('Błąd sprawdzenia kopii.');
 storage.setItem(checkpointKey,copy);
 if(storage.getItem(checkpointKey)!==copy)throw Error('Błąd odczytu kopii migracyjnej.');
 return copy;
}
function initializeStorage(callbacks){
 effects=callbacks;
 let parsed;
 try{
  const raw=localStorage.getItem(KEY);
  loadedRaw=raw;
  if(raw===null||detectFutureData(raw))return;
  parsed=JSON.parse(raw);
  state=readMain(parsed);
  needsMigrationSave=parsed.schemaVersion!==SCHEMA_VERSION;
 }catch(e){
  broken=true;
  if(futureData){
   effects.showError('Nie można otworzyć kolekcji. Dostępny jest eksport ratunkowy.');return;
  }
  effects.showError('Nie można odczytać zapisanych danych. Nie nadpisujemy ich. Spróbuj ponownie otworzyć stronę; "Wyczyść wszystko" pozwala świadomie zacząć od nowa.');
 }
}

function save(nextState=state, reset=false){
 if(broken&&!reset)return false;
 let previousMetrics, migratedMetrics;
 try{
  const raw=localStorage.getItem(KEY);
  let newer=false;
  try{newer=detectFutureData(raw);}catch(e){if(!reset)throw e;}
  if(newer||futureData){
   effects.onBlockedSave();return false;
  }
  if(raw!==loadedRaw){
   effects.showError('Dane zmieniły się w innej karcie. Odśwież widok przed zapisem.');return false;
  }
  if(needsMigrationSave && !reset){
   previousMetrics=localStorage.getItem(EVENTS_KEY);
   const copy=JSON.parse(migrationCopy(localStorage,raw));
   const serialized=JSON.stringify(copy.events);
   if(copy.events.length&&serialized!==previousMetrics){
    localStorage.setItem(EVENTS_KEY,serialized);
    migratedMetrics=serialized;
   }
  }
  const previous=state;
  const oldManifest=previous.manifest;
  const commit=()=>commitGenerations(localStorage,previous,nextState,raw);
  try{loadedRaw=commit();}
  catch(error){
   if(error.name!=='QuotaExceededError'||localStorage.getItem(EVENTS_KEY)===null||needsMigrationSave)throw error;
   clearMetrics();loadedRaw=commit();
  }
  needsMigrationSave=false;
  try{
   if(reset)localStorage.removeItem(checkpointKey);
  if(navigator.locks && (reset||oldManifest.some(item=>!nextState.manifest.some(active=>active.key===item.key))))cleanGenerations(localStorage,nextState.manifest);
  }catch{/* The root has already been committed. */}
  effects.clearError();return true;
 }
 catch(e){
  if(needsMigrationSave){
   // Keep the verified checkpoint and restore the old metrics if the root was never published.
   try{
    if(migratedMetrics!==undefined&&localStorage.getItem(KEY)===loadedRaw&&localStorage.getItem(EVENTS_KEY)===migratedMetrics){
     if(previousMetrics===null)localStorage.removeItem(EVENTS_KEY);
     else localStorage.setItem(EVENTS_KEY,previousMetrics);
    }
   }catch{/* The verified checkpoint still contains the metrics. */}
   broken=true;futureData={raw:loadedRaw,legacy:true};suspendMetrics(true);
   effects.onFutureData();effects.onBlockedSave();
   effects.showError('Migracja zatrzymana. Dotychczasowy zapis jest zachowany. Pobierz jego kopię, zwolnij miejsce i otwórz aplikację ponownie.');
   return false;
  }
  recordMetric('error','state_write');effects.showError('Nie udało się zapisać zmian w przeglądarce (np. brak miejsca lub zablokowany zapis). Bieżące dane są tylko w pamięci — skopiuj dane przed zamknięciem strony.');return false;}
}
function readStorageChange(){
 const raw=localStorage.getItem(KEY);
 if(detectFutureData(raw))return false;
 state=raw===null?fresh():readMain(JSON.parse(raw));
 needsMigrationSave=raw!==null&&JSON.parse(raw).schemaVersion!==4;
 loadedRaw=raw;futureData=null;suspendMetrics(false);
 return true;
}

function replaceState(nextState){state=nextState;}
function setBroken(value){broken=value;}

export {KEY, state, broken, needsMigrationSave, futureData, initializeStorage, save,
 readStorageChange, replaceState, setBroken};

export async function withWriteLock(action){
 const run=()=>{
  try{
   if(localStorage.getItem(KEY)!==loadedRaw){
    if(readStorageChange())broken=false;
    effects.onBlockedSave();
    effects.showError('Wczytano zmianę z innej karty. Sprawdź dane i powtórz czynność.');
    return;
   }
   return action();
  }catch(error){effects.showError('Nie udało się wykonać zapisu. '+error.message);}
 };
 // Bez Web Locks pomiar nadal działa; spójność zapisu pilnuje porównanie z loadedRaw w save().
 return navigator.locks?navigator.locks.request(KEY,run):run();
}
