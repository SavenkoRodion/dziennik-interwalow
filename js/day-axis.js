// @ts-check
/** @import {AxisKind, AxisRange, AxisPart, Assignment, JournalState, Running} from '../types/journal' */
import {currentAssignment} from './collections.js';

/** @type {Map<string, Intl.DateTimeFormat>} */
const formats=new Map();
/** Dzień kalendarzowy `RRRR-MM-DD` w podanej strefie IANA.
 * @param {number} time @param {string} zone @returns {string} */
export function dayKey(time,zone){
 let format=formats.get(zone);
 if(!format)formats.set(zone,format=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}));
 return format.format(time);
}
/** Pierwsza milisekunda dnia w strefie (doba może mieć 23 lub 25 h).
 * @param {string} day @param {string} zone @returns {number} */
function boundary(day,zone){
 const noon=Date.parse(day+'T12:00:00Z');
 if(!Number.isFinite(noon))throw Error('Nieprawidłowa data.');
 let lo=noon-2*86400000,hi=noon+2*86400000;
 while(hi-lo>1){
  const mid=Math.floor((lo+hi)/2);
  if(dayKey(mid,zone)<day)lo=mid;else hi=mid;
 }
 return hi;
}
/** @param {JournalState} state @param {string} day @param {number} [now] @param {Running | null} [current]
 * @returns {AxisRange} */
export function daySegments(state,day,now=Date.now(),current=state.current){
 const zone=state.timeZone;
 const start=boundary(day,zone);
 const end=boundary(new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10),zone);
 return splitRange(state,start,end,now,current);
}
/** @param {JournalState} state @param {number} start @param {number} end @param {number} now
 * @param {Running | null | undefined} current @returns {AxisRange} */
function splitRange(state,start,end,now,current){
 const decisions=new Map((state.collections.classifications??[]).map(row=>[row.id,row]));
 /** @type {Map<string, Assignment>} */
 const valid=new Map();
 /** @type {Map<number, {id: string | null, open: boolean}[]>} */
 const edges=new Map([[start,[]],[end,[]]]);
 /** @param {number} t @param {{id: string | null, open: boolean}} event */
 function add(t,event){let list=edges.get(t);if(!list)edges.set(t,list=[]);list.push(event);}
 /** @param {string | null} id @param {number} from @param {number} to */
 function insert(id,from,to){
  from=Math.max(start,from);to=Math.min(end,to);
  if(from>=to)return;
  add(from,{id,open:true});add(to,{id,open:false});
 }
 for(const entry of state.entries){
  insert(entry.id,entry.start,entry.end);
  const decision=currentAssignment(decisions.get(entry.id),entry);
  if(!decision)continue;
  valid.set(entry.id,decision);
  for(const part of decision.segments??[]){
   for(const edge of [part.from,part.to]){
    if(start<edge&&edge<end&&entry.start<edge&&edge<entry.end&&!edges.has(edge))edges.set(edge,[]);
   }
  }
 }
 if(current)insert(null,current.start,now);
 /** @type {Set<string | null>} */
 const active=new Set();
 /** @type {AxisPart[]} */
 const parts=[];
 const times=[...edges.keys()].sort((a,b)=>a-b);
 let covered=0;
 for(let i=0;i<times.length-1;i++){
  const from=times[i],to=times[i+1];
  for(const {id,open} of edges.get(from)??[])if(open)active.add(id);else active.delete(id);
  const ids=[...active],decision=ids[0]==null?undefined:valid.get(ids[0]);
  /** @type {AxisKind} */
  let kind='gap';
  /** @type {string | null} */
  let clusterId=null;
  if(ids.length){covered+=to-from;
   if(ids.length>1)kind='overlap';
   else if(ids[0]===null)kind='running';
   else if(decision?.kind==='single'){kind='cluster';clusterId=decision.clusterIds[0];}
   else if(decision?.kind==='mixed'){
    const segment=decision.segments?.find(part=>part.from<=from&&to<=part.to);
    kind=segment?'cluster':'mixed';clusterId=segment?.clusterId??null;
   }else kind='unknown';
  }
  parts.push({from,to,kind,clusterId,ids});
 }
 return {start,end,covered,parts};
}


/** Czas klastra razem z podklastrami i ID wpisów z aktualnym przypisaniem.
 * @param {JournalState} state @param {string} clusterId @returns {{ms: number, ids: string[]}} */
export function clusterProfile(state,clusterId){
 /** @type {Map<string | null | undefined, string[]>} */
 const children=new Map();
 for(const c of state.collections.clusters??[]){
  let list=children.get(c.parentId);
  if(!list)children.set(c.parentId,list=[]);
  list.push(c.id);
 }
 /** @type {Set<string | null>} */
 const family=new Set();
 const pending=[clusterId];
 while(pending.length){
  const id=/** @type {string} */(pending.pop());if(family.has(id))continue;
  family.add(id);for(const child of children.get(id)??[])pending.push(child);
 }
 if(!state.entries.length)return {ms:0,ids:[]};
 const first=state.entries.reduce((t,e)=>Math.min(t,e.start),Infinity);
 const last=state.entries.reduce((t,e)=>Math.max(t,e.end),0);
 const {parts}=splitRange(state,first,last,last,null);
 const ms=parts.reduce((sum,p)=>sum+(family.has(p.clusterId)?p.to-p.from:0),0);
 const refs=new Map((state.collections.classifications??[]).filter(row=>row.clusterIds.some(id=>family.has(id))).map(row=>[row.id,row]));
 return {ms,ids:state.entries.filter(e=>currentAssignment(refs.get(e.id),e)).map(e=>e.id)};
}
