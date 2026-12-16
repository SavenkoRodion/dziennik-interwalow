import {validTime,date} from './time.js';

const EVENTS_KEY = 'dziennik-interwalow-events-v1';
const DEVICE_KEY = 'dziennik-interwalow-device-v1';
// Retencja dotyczy wyłącznie technicznych zdarzeń; wpisy dziennika są poza tym modułem.
const RETENTION_DAYS = 30;
const MAX_EVENTS = 500;
const MAX_EVENTS_BYTES = 60000;
const LEGACY_MAX_EVENTS = 2000;
const LEGACY_MAX_EVENTS_BYTES = 300000;
const ACTION_KINDS = ['stop','edit','delete','copy','restore','update'];
const ERROR_KINDS = ['state_write','clipboard','sw_register','future_schema'];
const MODE_KINDS = ['standalone','browser','other'];
const USAGE_COUNTERS = ['opens','resumes',...ACTION_KINDS,...ERROR_KINDS,...MODE_KINDS];
const EVENT_KINDS = {
 visible:['open','resume'],
 action:ACTION_KINDS,
 error:ERROR_KINDS
};
const UUID = /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
const USAGE_ID = /^usage:(legacy|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]{32}):(\d{4}-\d{2}-\d{2})$/;

const pendingMetrics = new Map();
let pendingImports = [];
let metricTimer = null, noteMetric = null;
let wasVisible = false, hasBeenVisible = false;
let fallbackDeviceId = null;

let suspended=false;
export function suspendMetrics(value){
 suspended=value;
 if(value)discardPendingMetrics();
}

function validDay(day){
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
 const [year,month,dayOfMonth]=day.split('-').map(Number);
 const check=new Date(Date.UTC(year,month-1,dayOfMonth));
 return check.getUTCFullYear()===year&&check.getUTCMonth()===month-1&&check.getUTCDate()===dayOfMonth;
}
function localDeviceId(){
 try{
  const saved=JSON.parse(localStorage.getItem(DEVICE_KEY));
  if(saved && typeof saved.deviceId==='string' && UUID.test(saved.deviceId))return saved.deviceId;
 }catch(error){}
 if(!fallbackDeviceId)fallbackDeviceId=Array.from({length:32},()=>Math.floor(Math.random()*16).toString(16)).join('');
 return fallbackDeviceId;
}
function newMetric(type, at=Date.now()){
 const id=globalThis.crypto?.randomUUID?.()??
  Array.from({length:32},()=>Math.floor(Math.random()*16).toString(16)).join('');
 return {id,type,at,offset:-new Date(at).getTimezoneOffset()};
}
function emptyUsage(id,day,offset){
 const event={id,type:'usage',day,offset};
 for(const key of USAGE_COUNTERS)event[key]=0;
 return event;
}
function validUsage(event){
 if(!event||event.type!=='usage'||!validDay(event.day)||
    !Number.isSafeInteger(event.offset)||Math.abs(event.offset)>1440)return false;
 const match=typeof event.id==='string'?event.id.match(USAGE_ID):null;
 if(!match||match[2]!==event.day)return false;
 const keys=['id','type','day','offset',...USAGE_COUNTERS];
 if(Object.keys(event).length!==keys.length||!keys.every(key=>Object.hasOwn(event,key)))return false;
 return USAGE_COUNTERS.every(key=>Number.isSafeInteger(event[key])&&event[key]>=0);
}
function validLegacyMetric(event){
 if(!event||typeof event.id!=='string'||!UUID.test(event.id))return false;
 if(!Number.isSafeInteger(event.at)||!validTime(event.at)||!Number.isInteger(event.offset)||Math.abs(event.offset)>1440)return false;
 const base=['id','type','at','offset'];
 let fields;
 switch(event.type){
  case 'visible':
   fields=['kind','mode'];
   if(!MODE_KINDS.includes(event.mode))return false;
   break;
  case 'action':
  case 'error':
   fields=['kind'];
   break;
  case 'note':
   fields=['firstMs','lastMs','chars','end'];
   if(!Number.isSafeInteger(event.chars)||event.chars<0||
      !['done','replaced','hidden','pending'].includes(event.end))return false;
   if(event.firstMs===null){
    if(event.lastMs!==null||event.chars!==0)return false;
   }else if(!Number.isSafeInteger(event.firstMs)||!Number.isSafeInteger(event.lastMs)||
            event.firstMs<0||event.lastMs<event.firstMs)return false;
   break;
  default:return false;
 }
 if(event.type!=='note'&&!EVENT_KINDS[event.type].includes(event.kind))return false;
 return Object.keys(event).length===base.length+fields.length&&
  [...base,...fields].every(key=>Object.hasOwn(event,key));
}
function validMetric(event){
 return validUsage(event)||validLegacyMetric(event);
}
function mergeUsage(local,incoming){
 const merged={...local};
 for(const key of USAGE_COUNTERS)merged[key]=Math.max(local[key],incoming[key]);
 return merged;
}
function preferMetric(local,incoming){
 if(!local)return incoming;
 if(local.type==='usage'&&incoming.type==='usage')return mergeUsage(local,incoming);
 if(local.type!=='note'||incoming.type!=='note'||local.end!=='pending')return local;
 if(incoming.end!=='pending'||(incoming.lastMs??-1)>(local.lastMs??-1))return incoming;
 return local;
}
function readMetricArray(events){
 if(!Array.isArray(events))return [];
 const unique=new Map();
 for(const event of events){
  if(validMetric(event))unique.set(event.id,preferMetric(unique.get(event.id),event));
 }
 return [...unique.values()];
}
function storedMetrics(){
 try{return readMetricArray(JSON.parse(localStorage.getItem(EVENTS_KEY)));}
 catch(error){return [];}
}
function offsetAt(at){return -new Date(at).getTimezoneOffset();}
function dayFromEvent(event){
 const moment=new Date(event.at+event.offset*60000);
 if(Number.isNaN(moment.getTime()))return null;
 const year=moment.getUTCFullYear();
 if(year<0||year>9999)return null;
 return `${String(year).padStart(4,'0')}-${String(moment.getUTCMonth()+1).padStart(2,'0')}-${String(moment.getUTCDate()).padStart(2,'0')}`;
}
function cutoffDay(now){
 const local=new Date(now+offsetAt(now)*60000);
 const cutoff=new Date(Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate()-(RETENTION_DAYS-1)));
 return `${String(cutoff.getUTCFullYear()).padStart(4,'0')}-${String(cutoff.getUTCMonth()+1).padStart(2,'0')}-${String(cutoff.getUTCDate()).padStart(2,'0')}`;
}
function compareEvents(a,b){
 const da=a.type==='usage'?a.day:dayFromEvent(a);
 const db=b.type==='usage'?b.day:dayFromEvent(b);
 if(da!==db)return da<db?-1:1;
 const usageA=a.type==='usage'?1:0,usageB=b.type==='usage'?1:0;
 if(usageA!==usageB)return usageA-usageB;
 const atA=a.at??0,atB=b.at??0;
 if(atA!==atB)return atA-atB;
 return a.id.localeCompare(b.id);
}
function normalizeEvents(events,now){
 const cutoff=cutoffDay(now);
 const usage=new Map();
 const rows=[];
 function legacyUsage(event,day){
  const id=`usage:legacy:${day}`;
  let record=usage.get(id);
  if(!record){record=emptyUsage(id,day,event.offset);usage.set(id,record);}
  return record;
 }
 for(const event of readMetricArray(events)){
  if(event.type==='usage'){
   if(event.day<cutoff)continue;
   usage.set(event.id,mergeUsage(usage.get(event.id)??event,event));
   continue;
  }
  const day=dayFromEvent(event);
  if(!day||day<cutoff)continue;
  if(event.type==='visible'){
   const record=legacyUsage(event,day);
   record[event.kind==='open'?'opens':'resumes']++;
   record[event.mode]++;
  }else if(event.type==='action'){
   legacyUsage(event,day)[event.kind]++;
  }else if(event.type==='error'){
   legacyUsage(event,day)[event.kind]++;
   rows.push(event);
  }else if(event.type==='note'){
   rows.push(event);
  }
 }
 for(const event of usage.values())rows.push(event);
 rows.sort(compareEvents);
 return rows;
}
function mergedBatch(batch,stored){
 const merged=new Map(readMetricArray(stored).map(event=>[event.id,event]));
 let hasImports=false;
 for(const {event,imported} of batch){
  const local=merged.get(event.id);
  const chosen=!imported&&local?.type==='note'&&local.end==='pending'
   ? event : preferMetric(local,event);
  merged.set(event.id,chosen);
  hasImports ||= imported&&chosen!==local;
 }
 return {events:[...merged.values()],hasImports};
}
function serializePacked(events,maxEvents,maxBytes){
 let bytes=2;
 const parts=[];
 let first=events.length;
 while(first>0&&parts.length<maxEvents){
  const part=JSON.stringify(events[first-1]);
  // Walidowane rekordy zawierają wyłącznie ASCII. Długość to liczba bajtów UTF-8.
  const nextSize=bytes+part.length+(parts.length?1:0);
  if(nextSize>maxBytes)break;
  parts.push(part);
  bytes=nextSize;
  first--;
 }
 return {events:events.slice(first),serialized:'['+parts.reverse().join(',')+']'};
}
function packMetrics(batch,stored,{now=Date.now()}={}){
 const {events}=mergedBatch(batch,stored);
 return serializePacked(normalizeEvents(events,now),MAX_EVENTS,MAX_EVENTS_BYTES);
}
// Kopia sprzed migracji v3 musi pozostać czytelna dla starszej wersji, więc nie zwija jej zdarzeń.
function packLegacyMetrics(batch,stored){
 const {events,hasImports}=mergedBatch(batch,stored);
 if(hasImports)events.sort((a,b)=>(a.at??0)-(b.at??0)||a.id.localeCompare(b.id));
 return serializePacked(events,LEGACY_MAX_EVENTS,LEGACY_MAX_EVENTS_BYTES);
}
function metricSnapshot(){
 return packMetrics(metricBatch(),storedMetrics()).events;
}
function rawMetricSnapshot(){
 return packLegacyMetrics([],storedMetrics()).events;
}
function metricBatch(){
 return [...pendingMetrics.values(),...pendingImports.map(event=>({event,imported:true}))];
}
function flushMetrics(){
 clearTimeout(metricTimer);
 metricTimer=null;
 if(!pendingMetrics.size&&!pendingImports.length)return;
 const batch=metricBatch();
 pendingMetrics.clear();
 pendingImports=[];
 try{localStorage.setItem(EVENTS_KEY,packMetrics(batch,storedMetrics()).serialized);}
 catch(error){
  if(noteMetric&&batch.some(({event})=>event.id===noteMetric.event.id))noteMetric=null;
 }
}
function queueMetric(event){
 if(suspended)return;
 pendingMetrics.set(event.id,{event,imported:false});
 if(pendingMetrics.size>MAX_EVENTS)pendingMetrics.delete(pendingMetrics.keys().next().value);
 if(metricTimer===null)metricTimer=setTimeout(flushMetrics,800);
}
function currentUsage(at){
 const day=date(at),offset=offsetAt(at),id=`usage:${localDeviceId()}:${day}`;
 let base=pendingMetrics.get(id)?.event??null;
 for(const event of pendingImports){
  if(event.id===id)base=base?mergeUsage(base,event):event;
 }
 if(!base){
  const stored=storedMetrics().find(event=>event.id===id);
  if(stored?.type==='usage')base=stored;
 }
 if(!base||!validUsage(base))return emptyUsage(id,day,offset);
 return {...base,day,offset};
}
function updateUsage(patch,at){
 if(suspended)return;
 const base=currentUsage(at);
 const next={...base};
 for(const [key,delta] of Object.entries(patch))next[key]=base[key]+delta;
 queueMetric(next);
}
function recordMetric(type,kind){
 const at=Date.now();
 if(type==='action'&&ACTION_KINDS.includes(kind)){updateUsage({[kind]:1},at);return;}
 if(type==='error'&&ERROR_KINDS.includes(kind)){
  updateUsage({[kind]:1},at);
  queueMetric({...newMetric('error',at),kind});
 }
}
function discardPendingMetrics(){
 clearTimeout(metricTimer);
 metricTimer=null;
 pendingMetrics.clear();
 pendingImports=[];
 noteMetric=null;
}
function clearMetrics(){
 discardPendingMetrics();
 try{localStorage.removeItem(EVENTS_KEY);}catch(error){}
}
function localStorageEventMatchesRemoval(){
 try{return localStorage.getItem(EVENTS_KEY)===null;}
 catch(error){return false;}
}
function finishNoteMetric(end){
 if(!noteMetric)return;
 queueMetric({...noteMetric.event,end});
 noteMetric=null;
}
function hideMetrics(){
 wasVisible=false;
 finishNoteMetric('hidden');
 flushMetrics();
}
function trackVisibility(){
 const visible=document.visibilityState==='visible';
 if(visible===wasVisible)return;
 if(!visible){hideMetrics();return;}
 const mode=matchMedia('(display-mode: standalone)').matches?'standalone':
  matchMedia('(display-mode: browser)').matches?'browser':'other';
 updateUsage(hasBeenVisible?{resumes:1,[mode]:1}:{opens:1,[mode]:1},Date.now());
 wasVisible=true;
 hasBeenVisible=true;
}

function beginNoteMetric(entryId, endedAt){
 finishNoteMetric('replaced');
 noteMetric={entryId,endedAt,event:{...newMetric('note'),firstMs:null,lastMs:null,chars:0,end:'pending'}};
 queueMetric(noteMetric.event);
}

function updateNoteMetric(entryId, note, inputAt){
 if(noteMetric?.entryId!==entryId)return;
 const elapsed=Math.round(inputAt-noteMetric.endedAt);
 let chars=0;
 for(const character of note)chars++;
 const event=noteMetric.event;
 noteMetric.event={...event,firstMs:event.firstMs??elapsed,lastMs:elapsed,chars};
 queueMetric(noteMetric.event);
}

function queueImportedMetrics(events){
 pendingImports=packMetrics(
  events.map(event=>({event,imported:true})),pendingImports
 ).events;
 if(pendingImports.length&&metricTimer===null)metricTimer=setTimeout(flushMetrics,800);
}

export {EVENTS_KEY, readMetricArray, packMetrics, packLegacyMetrics, metricSnapshot, rawMetricSnapshot, recordMetric, clearMetrics,
 discardPendingMetrics, localStorageEventMatchesRemoval, noteMetric, beginNoteMetric,
 updateNoteMetric, finishNoteMetric, trackVisibility, hideMetrics, queueImportedMetrics};
