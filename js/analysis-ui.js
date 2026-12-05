import {$,desktop,span,showOriginal,renderList} from './presentation.js';
import {KEY,state,broken,save,replaceState,withWriteLock} from './storage.js';
import {batchSize,makeRequest,reviewResponse,applyReview,undoBatch} from './cluster-ai.js';
import {dayKey,daySegments,clusterProfile} from './day-axis.js';
import {revise,currentAssignment} from './collections.js';
import {download,jsonFile} from './transfer-ui.js';
import {encodeDecisions} from './exchange.js';

const labels={gap:'Brak zapisu',mixed:'Mieszane',overlap:'Nakładanie wpisów',running:'Trwa',unknown:'Bez przypisania'};
const colors={gap:'transparent',mixed:'#8873ac',overlap:'#b55138',running:'#366bcd',unknown:'#929292'};
function node(tag,text){const el=document.createElement(tag);el.textContent=text;return el;}
function button(text,act){const el=node('button',text);el.onclick=act;return el;}
const status=text=>{$('analysisStatus').textContent=text;};
function run(action){return async()=>{try{await action();}catch(error){status(error.message);}};}

function assignmentEditor(entry,assignment,clusters,onSave){
 const editor=document.createElement('details');
 editor.append(node('summary','Popraw przypisanie'));
 const choices=new Map();
 for(const cluster of clusters){
  const label=node('label',''),check=document.createElement('input');
  check.type='checkbox';check.checked=assignment?.clusterIds.includes(cluster.id)??false;
  label.append(check,' '+cluster.name);editor.append(label);choices.set(cluster.id,check);
 }
 const parts=node('div','');
 function addPart(part){
  const row=node('fieldset','');row.append(node('legend','Rozliczony odcinek'));
  const select=document.createElement('select');select.setAttribute('aria-label','Klaster odcinka');
  for(const cluster of clusters)select.add(new Option(cluster.name,cluster.id));
  if(part)select.value=part.clusterId;
  function seconds(label,value){
   const field=node('label',label),input=document.createElement('input');
   input.type='number';input.min='0';input.step='0.001';input.max=String((entry.end-entry.start)/1000);
   if(value!==undefined)input.value=String((value-entry.start)/1000);
   field.append(input);row.append(field);return input;
  }
  const from=seconds('Od sekundy',part?.from),to=seconds('Do sekundy',part?.to);
  row.append(select,button('Usuń odcinek',()=>row.remove()));
  row.readSegment=()=>{
   if(from.value===''||to.value===''||!from.validity.valid||!to.validity.valid)throw Error('Sprawdź granice odcinka.');
   return {from:entry.start+Math.round(from.valueAsNumber*1000),to:entry.start+Math.round(to.valueAsNumber*1000),clusterId:select.value};
  };
  parts.append(row);
 }
 for(const part of assignment?.segments??[])addPart(part);
 editor.append(parts);
 if(clusters.length>1)editor.append(button('Rozlicz część mieszanego wpisu',()=>addPart()));
 editor.append(button('Zapisz ręczne przypisanie',run(()=>{
  const clusterIds=[...choices].filter(([,check])=>check.checked).map(([id])=>id);
  const segments=[...parts.children].map(row=>row.readSegment()).sort((a,b)=>a.from-b.from);
  if(segments.length&&clusterIds.length<2)throw Error('Do podziału czasu zaznacz co najmniej dwa klastry.');
  if(segments.some((s,i)=>!clusterIds.includes(s.clusterId)||s.from>=s.to||(i>0&&s.from<segments[i-1].to)))throw Error('Wybierz zaznaczony klaster i rozłączne odcinki o dodatniej długości.');
  const kind=clusterIds.length>1?'mixed':clusterIds.length?'single':'unknown';
  return onSave({kind,clusterIds,segments:segments.length?segments:undefined});
 })));
 return editor;
}

export function setupAnalysis(){
 let prepared=null,review=null,choices=new Map(),reviewRevision=null,requestRevision=null,previewNumber=0;
 function clearPreview(){
  previewNumber++;
  prepared=review=null;$('requestPanel').hidden=$('aiCommit').hidden=true;
  $('aiRows').replaceChildren();$('requestText').value='';
 }
 function commit(expected,build,done){
  return withWriteLock(()=>{
   if(broken||state.revision!==expected){clearPreview();draw();status('Dane zmieniły się. Przygotuj podgląd ponownie.');return;}
   const next={...state,collections:build()};
   if(!save(next)){status('Zmiany nie zostały zapisane.');return;}
   replaceState(next);renderList();clearPreview();draw();done?.();
  });
 }
 function sources(ids,cluster=null){
  const detail=$('axisDetail');detail.replaceChildren(node('h3','Źródła'));
  if(cluster){
   detail.firstChild.textContent=cluster.name;
   const profile=clusterProfile(state,cluster.id);ids=profile.ids;
   detail.append(node('p','Rozliczony czas: '+Math.round(profile.ms/60000)+' min · wpisy i wzmianki: '+ids.length));
   const field=(label,input)=>{const wrapper=node('label',label+' ');wrapper.append(input);return wrapper;};
   const aliases=document.createElement('input');aliases.value=(cluster.aliases??[]).join(', ');
   const lifecycle=document.createElement('input');lifecycle.value=cluster.status??'Aktywny';lifecycle.maxLength=80;
   lifecycle.setAttribute('list','clusterStates');
   const pin=document.createElement('input');pin.type='checkbox';pin.checked=!!cluster.pinned;
   const parent=document.createElement('select');parent.add(new Option('Brak',''));
   for(const other of state.collections.clusters)if(other.id!==cluster.id)parent.add(new Option(other.name,other.id));
   parent.value=cluster.parentId??'';
   const rename=document.createElement('input');rename.value=cluster.name;rename.maxLength=160;rename.setAttribute('aria-label','Nazwa klastra');
   const color=document.createElement('input');color.type='color';color.value=cluster.color;color.setAttribute('aria-label','Kolor klastra');
   const revision=state.revision;
   detail.append(field('Nazwa',rename),field('Kolor',color),field('Aliasy po przecinku',aliases),field('Stan',lifecycle),field('Klaster nadrzędny',parent),field('Przypnij',pin),button('Zapisz klaster',()=>{
    if(!rename.value.trim())return;
    const nextStatus=lifecycle.value.trim()||'Aktywny';
    const statusHistory=[...(cluster.statusHistory??[])];
    if(nextStatus!==(cluster.status??'Aktywny'))statusHistory.push({at:Date.now(),status:nextStatus});
    const updated=revise(cluster,{name:rename.value.trim(),color:color.value,aliases:aliases.value.split(',').map(s=>s.trim()).filter(Boolean),
     status:nextStatus,statusHistory,parentId:parent.value||null,pinned:pin.checked});
    commit(revision,()=>({...state.collections,clusters:state.collections.clusters.map(c=>c.id===cluster.id?updated:c)}),()=>status('Zapisano klaster.'));

   }));
  }
  const clusters=state.collections.clusters??[];
  const current=new Map((state.collections.classifications??[]).map(x=>[x.id,x]));
  for(const id of ids){
   const entry=state.entries.find(e=>e.id===id);
   if(!entry){detail.append(node('p','Aktywny pomiar'));continue;}
   detail.append(node('strong',span(entry)),node('p',entry.note||'Bez notatki'),button('Otwórz wpis w dzienniku',()=>{$('analysis').close();showOriginal(entry);}));
   const assignment=current.get(id);
   if(assignment?.clusterIds.length){
    const linked=assignment.clusterIds.map(cid=>clusters.find(c=>c.id===cid)?.name??cid);
    detail.append(node('p',(assignment.kind==='mixed'?'Wzmianki · ':'Przypisanie · ')+linked.join(' + ')));
   }
   if(assignment?.origin==='ai'&&assignment.entryRevision!==entry.revisionId)detail.append(node('p','Treść wpisu zmieniła się po klasyfikacji.'));
   if(assignment?.reason)detail.append(node('p','Uzasadnienie AI · '+assignment.reason));
   const revision=state.revision;
   detail.append(assignmentEditor(entry,assignment,clusters,fields=>commit(revision,()=>{
    const row=revise(assignment,{id,entryRevision:entry.revisionId,...fields,origin:'manual',batchId:null,reason:'',quote:''});
    return {...state.collections,classifications:[...(state.collections.classifications??[]).filter(x=>x.id!==id),row]};
   },()=>sources(ids))));
  }
  detail.focus();
 }
 function drawDay(){
  if(!$('axisDate').value)return;
  const snapshot=desktop?state.localTransfer?.snapshot:null;
  const now=desktop?(snapshot?.at??Date.now()):Date.now();
  const axis=daySegments(state,$('axisDate').value,now,desktop?snapshot?.current??null:state.current);
  const end=Math.min(axis.end,Math.max(axis.start,now));
  const clock=new Intl.DateTimeFormat('pl',{timeZone:state.timeZone,hour:'2-digit',minute:'2-digit'});
  const clusters=new Map((state.collections.clusters??[]).map(c=>[c.id,c]));
  const summary='Zapisano '+Math.round(axis.covered/60000)+' min · '+state.timeZone;
  $('axisSummary').textContent=summary+(end>axis.start?' · pokrycie '+Math.round(axis.parts.reduce((ms,p)=>ms+(p.kind==='gap'?0:Math.max(0,Math.min(end,p.to)-p.from)),0)*100/(end-axis.start))+'%':'');
  $('axisBar').replaceChildren();$('axisParts').replaceChildren();
  for(const part of axis.parts){
   const cluster=clusters.get(part.clusterId);
   const color=cluster?.color??colors[part.kind]??colors.unknown;
   const title=clock.format(part.from)+'–'+(part.to===axis.end?'24:00':clock.format(part.to))+' · '+(cluster?.name??labels[part.kind]??labels.unknown);
   const bar=node('span','');bar.style.width=(part.to-part.from)*100/(axis.end-axis.start)+'%';bar.style.background=color;bar.title=title;
   if(part.ids.length)bar.onclick=()=>sources(part.ids);
   $('axisBar').append(bar);
   const row=part.ids.length?button(title,()=>sources(part.ids)):node('p',title);
   row.style.setProperty('--segment',color);$('axisParts').append(row);
  }
 }
 function draw(){
  drawDay();$('axisDetail').replaceChildren();
  drawClusters();
  drawBatchControls();
 }
 function drawClusters(){
  const list=$('clusterList');list.replaceChildren();
  const query=$('clusterSearch').value.toLocaleLowerCase('pl').trim();
  const entries=new Map(state.entries.map(entry=>[entry.id,entry]));
  for(const cluster of [...(state.collections.clusters??[])].sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||a.name.localeCompare(b.name,'pl'))){
   if(query&&![cluster.name,...(cluster.aliases??[])].some(s=>s.toLocaleLowerCase('pl').includes(query)))continue;
   const ids=(state.collections.classifications??[]).filter(a=>a.clusterIds.includes(cluster.id)&&currentAssignment(a,entries.get(a.id))).map(a=>a.id);
   const b=button((cluster.pinned?'★ ':'')+cluster.name+' · '+ids.length,()=>sources(ids,cluster));b.style.setProperty('--segment',cluster.color);list.append(b);
  }
 }
 function drawBatchControls(){
  const page=$('aiPage'),prior=page.value;page.replaceChildren();
  for(let i=0;i<state.entries.length;i+=batchSize)page.add(new Option((i+1)+'–'+Math.min(i+batchSize,state.entries.length),String(i/batchSize)));
  if(page.length>1)page.add(new Option('Cała historia · najpierw wspólny słownik','-1'),0);
  if([...page.options].some(option=>option.value===prior))page.value=prior;
  $('aiPrepare').disabled=!page.length;
  $('aiHistory').replaceChildren();
  for(const batch of state.collections.ai??[]){
   if(batch.status!=='reviewed'||!batch.undo?.length)continue;
   const revision=state.revision;
   $('aiHistory').append(button('Cofnij partię · '+new Date(batch.updatedAt).toLocaleString('pl'),()=>commit(revision,()=>undoBatch(state.collections,batch),()=>status('Cofnięto decyzje tej partii.'))));
  }
 }
 $('clusterSearch').oninput=drawClusters;
 let timer;
 window.addEventListener('storage',event=>{
  if(!$('analysis').open||(event.key!==KEY&&event.key!==null))return;
  if(broken){$('analysis').close();return;}
  clearPreview();draw();status('Wczytano zmiany z innej karty.');
 });
 $('openAnalysis').onclick=()=>{
  if(broken)return;
  const latest=desktop?state.entries.reduce((at,entry)=>Math.max(at,entry.end),0):0;
  $('axisDate').value=dayKey((desktop&&state.localTransfer?.snapshot?.current?state.localTransfer.snapshot.at:latest)||Date.now(),state.timeZone);
  draw();$('analysis').showModal();
  if(!desktop)timer=setInterval(drawDay,60000);
 };
 $('analysis').addEventListener('close',()=>{clearInterval(timer);clearPreview();$('aiText').value='';status('');});
 $('closeAnalysis').onclick=()=>$('analysis').close();
 $('axisDate').onchange=()=>{drawDay();$('axisDetail').replaceChildren();};
 $('addCluster').onclick=()=>{
  const name=$('clusterName').value.trim(),color=$('clusterColor').value;
  if(!name){status('Wpisz nazwę klastra.');return;}
  commit(state.revision,()=>({...state.collections,clusters:[...(state.collections.clusters??[]),revise(null,{id:crypto.randomUUID(),name,color})]}),()=>{$('clusterName').value='';status('Dodano klaster.');});
 };
 $('aiPage').onchange=clearPreview;
 $('aiPrepare').onclick=run(async()=>{
  const revision=state.revision,page=$('aiPage').value;
  const result=await makeRequest(state,Number(page));
  if(revision!==state.revision||page!==$('aiPage').value||!$('analysis').open){status('Przygotuj aktualną partię.');return;}
  prepared=result;requestRevision=revision;
  $('requestText').value=JSON.stringify(result.request,null,2);$('requestPanel').hidden=false;
 });
 $('aiDownload').onclick=()=>{
  if(!prepared)return;
  const {request,batch}=prepared;
  commit(requestRevision,()=>({...state.collections,ai:[...(state.collections.ai??[]),batch]}),()=>{
   download(jsonFile(JSON.stringify(request,null,2),'klastry-zadanie'));status('Zapisano partię. Wczytaj odpowiedź swojego modelu.');
  });
 };
 async function preview(text){
  clearPreview();const revision=state.revision,number=previewNumber;
  const result=await reviewResponse(state,text);
  if(number!==previewNumber)return;
  if(state.revision!==revision||!$('analysis').open){status('Dane zmieniły się. Powtórz podgląd.');return;}
  review=result;reviewRevision=revision;choices=new Map();
  for(const {cluster,blocked} of result.candidates??[]){
   const card=node('article',cluster.name);card.className='ai-review';
   if(blocked)card.append(node('span',blocked));
   else{
    const select=document.createElement('select');select.setAttribute('aria-label','Decyzja dla '+cluster.name);
    select.add(new Option('Dodaj do słownika','accept'));select.add(new Option('Odrzuć','reject'));
    select.onchange=()=>choices.set(cluster.id,select.value);choices.set(cluster.id,'accept');card.append(select);
   }
   $('aiRows').append(card);
  }
  for(const {entry,proposal:p,blocked} of result.rows){
   const card=node('article','');card.className='ai-review';
   card.append(node('p','Oryginał · '+(entry?.note??'Usunięty wpis')));
   const side=node('div','');
   side.append(node('strong',p.clusterIds.map(id=>result.dictionary.get(id).name).join(' + ')||'Bez przypisania'),node('p',p.quote+' · '+p.reason));
   if(blocked)side.append(node('p',blocked));
   else{
    const select=document.createElement('select');select.setAttribute('aria-label','Decyzja dla '+p.entryId);
    for(const [value,label] of [['accept','Przyjmij'],['reject','Odrzuć'],['','Zostaw na później']])select.add(new Option(label,value));
    for(const c of result.dictionary.values())select.add(new Option('Popraw na '+c.name,'pick:'+c.id));
    choices.set(p.entryId,'accept');select.onchange=()=>choices.set(p.entryId,select.value);
    side.append(select);
   }
   card.append(side);$('aiRows').append(card);
  }
  $('aiCommit').hidden=!choices.size;status('Pozycje do decyzji: '+choices.size);
 }
 $('aiReview').onclick=run(()=>preview($('aiText').value));
 $('aiFile').onchange=run(async()=>{
  const file=$('aiFile').files[0];$('aiFile').value='';
  if(!file)return;if(file.size>4000000)throw Error('Maksymalny rozmiar odpowiedzi to 4 MB.');
  await preview(await file.text());
 });
 $('aiCommit').onclick=()=>{
  if(review)commit(reviewRevision,()=>applyReview(state,review,choices),()=>status('Zapisano decyzje.'));
 };
 $('decisionsExport').onclick=()=>{
  download(jsonFile(encodeDecisions(state),'decyzje-klastrow'));
 };
}

