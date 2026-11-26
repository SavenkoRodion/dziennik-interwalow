import {validTime} from './time.js';

import {validateCollections,validateManifest} from './collections.js';
const SCHEMA_VERSION = 4;
const metadata=()=>({journalId:crypto.randomUUID(),revision:crypto.randomUUID(),manifest:[],collections:{},timeZone:'Europe/Warsaw'});
export function legacyRecord(entry){
 const {revisionId,previousRevisionId,updatedAt,...fields}=entry;return fields;
}
export function upgradeEntry(entry){
 if(entry.revisionId)return entry;
 let a=2166136261,b=5381;
 const data=JSON.stringify([entry.id,entry.start,entry.end,entry.note,entry.tag,entry.blocked]);
 for(let i=0;i<data.length;i++){const unit=data.charCodeAt(i);a=Math.imul(a^unit,16777619);b=Math.imul(b,33)^unit;}
 return {...entry,revisionId:'legacy:'+entry.id+':'+(a>>>0).toString(16)+'-'+(b>>>0).toString(16),previousRevisionId:null,updatedAt:entry.end};
}
export function legacyState(state){
 const {journalId,revision,manifest,collections,timeZone,deletedEntries,...old}=state;
 return {...old,schemaVersion:3,entries:old.entries.map(legacyRecord)};
}
const fresh = () => ({...metadata(),schemaVersion:SCHEMA_VERSION,session:null,current:null,entries:[],editor:null,wake:false,filter:'today',lastBackupAt:null});

function validateBase(s) {
 if (!s || typeof s!=='object' || Array.isArray(s) || !Array.isArray(s.entries) || typeof s.wake!=='boolean' || !['today','all'].includes(s.filter)) throw Error('Nieprawidłowa struktura stanu.');
 if (s.session!==null && (!s.session || !validTime(s.session.start) || (s.session.end!==null && (!validTime(s.session.end) || s.session.end<s.session.start)))) throw Error('Nieprawidłowy zakres pomiaru.');
 if (s.current!==null && (!s.current || !validTime(s.current.start) || !s.session || s.session.end!==null || s.current.start<s.session.start)) throw Error('Nieprawidłowy bieżący interwał.');
 if (s.session && s.session.end===null && s.current===null) throw Error('Brak bieżącego interwału w aktywnym pomiarze.');
 const ids = new Set();
 for (const e of s.entries) {if (!e || typeof e.id!=='string' || !e.id || ids.has(e.id) || !validTime(e.start) || !validTime(e.end) || e.end<e.start || typeof e.note!=='string' || typeof e.blocked!=='boolean') throw Error('Nieprawidłowy interwał lub powtórzony identyfikator.');ids.add(e.id);}
 if (s.editor!==null && (typeof s.editor!=='string' || !ids.has(s.editor))) throw Error('Nieprawidłowy edytowany wpis.');
 return s;
}
function validateV1(s) {validateBase(s);return s;}
// Każda kolejna migracja ma osobną funkcję i zachowuje pozostałe pola.
function migrateV1ToV2(s) {
 return {...s,schemaVersion:2,entries:s.entries.map(e=>({...e,tag:e.tag??''})),lastBackupAt:s.lastBackupAt??null};
}
function validateVersion(s, version) {
 validateBase(s);
 if(s.schemaVersion!==version || (s.lastBackupAt!==null&&!validTime(s.lastBackupAt)) || s.entries.some(e=>typeof e.tag!=='string')) throw Error('Nieprawidłowa struktura wersjonowanych danych.');
 return s;
}
function migrateState(s) {
 let version=s?.schemaVersion??s?.version;
 if(s&&s.schemaVersion==null&&[2,3].includes(version))s={...s,schemaVersion:version};
 if(version===1){validateV1(s);s=migrateV1ToV2(s);version=2;}
 if(version===2){validateVersion(s,2);s={...s,schemaVersion:3};version=3;}
 if(version===3){
  const {events,...legacy}=validateVersion(s,3);
  return {...legacy,...metadata(),schemaVersion:4,entries:legacy.entries.map(upgradeEntry)};
 }
 if(version!==SCHEMA_VERSION)throw Error('Nieobsługiwana wersja danych. Nie zmieniono lokalnych danych.');
 const {events, ...mainState} = validateVersion(s,4);
 if(typeof s.journalId!=='string'||!s.journalId||typeof s.revision!=='string'||!s.revision||typeof s.timeZone!=='string')throw Error('Niepełny stan v4.');
 new Intl.DateTimeFormat('pl',{timeZone:s.timeZone});
 validateManifest(s.manifest);
 if(s.collections)validateCollections(s.collections);
 if(s.entries.some(e=>typeof e.revisionId!=='string'||!e.revisionId))throw Error('Brak rewizji wpisu.');
 return mainState;
}
export {SCHEMA_VERSION, fresh, validateVersion, migrateState};
