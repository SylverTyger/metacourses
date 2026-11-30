import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {createHash,createHmac,timingSafeEqual,randomUUID,randomBytes} from 'node:crypto';
import {createEngine} from './engine.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const equal=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)};
const idOK=s=>/^[0-9a-f-]{36}$/.test(s||'');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const response=(obj,status=200,headers={})=>Response.json(obj,{status,headers:{'Cache-Control':'no-store',...headers}});
export function sign(code,value){return createHmac('sha256',code).update(value).digest('hex')}
export function validSession(req,code){if(!code||code.length<20)return false;const cookie=req.headers.get('cookie')?.match(/(?:^|;\s*)mc_pilot=([^;]+)/)?.[1]||'';const [expires,sig]=cookie.split('.');return /^\d+$/.test(expires)&&Number(expires)>Date.now()&&equal(sig,sign(code,'session:'+expires));}
export function login(req,code,body){if(!code)return response({error:'Configuration diagnostic: PILOT_ACCESS_CODE is missing from the server environment.'},503);if(code.length<20)return response({error:'Configuration diagnostic: PILOT_ACCESS_CODE is present but shorter than 20 characters.'},503);if(!equal(body?.code,code))return response({error:'Incorrect access code.'},401);const exp=Date.now()+7*86400000;return response({ok:true},200,{'Set-Cookie':`mc_pilot=${exp}.${sign(code,'session:'+exp)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800`});}
const safeRel=s=>typeof s==='string'&&s.length<240&&s.split('/').every(p=>/^[a-zA-Z0-9._-]+$/.test(p)&&p!=='.'&&p!=='..');
const manifestKey='workspace/manifest';
export async function manifest(store){return await store.get(manifestKey,{type:'json'})||{files:{},active:null};}
function walk(dir,rel=''){return fs.readdirSync(path.join(dir,rel),{withFileTypes:true}).flatMap(f=>{const p=rel?`${rel}/${f.name}`:f.name;return f.isDirectory()?walk(dir,p):f.isFile()&&!p.endsWith('.tmp')&&!p.includes('.pending.')?[p]:[];});}
async function hydrate(store,dir,m,assets){for(const [rel,entry] of Object.entries(m.files)){if(!safeRel(rel))throw Error('Invalid stored filename');if(!assets&&entry.text===undefined)continue;const b=entry.text!==undefined?Buffer.from(entry.text):await store.get('asset/'+entry.hash,{type:'arrayBuffer'});if(b==null)throw Error('Stored asset missing');const f=path.join(dir,rel);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,Buffer.from(b));}}
// Merge changed files using a compare-and-swap manifest. Faculty and assessments never overwrite authorship.
async function checkpoint(store,dir,previous,active,lane='author'){
 const local={},uploads=[];for(const rel of walk(dir)){const b=fs.readFileSync(path.join(dir,rel)),hash=sha(b);local[rel]=rel.endsWith('.json')?{hash,text:b.toString('utf8')}:{hash,size:b.length};if(!rel.endsWith('.json')&&previous.files[rel]?.hash!==hash)uploads.push([hash,b]);}for(const [hash,b] of uploads)await store.set('asset/'+hash,new Uint8Array(b),{onlyIfNew:true});
 const changed=new Set([...Object.keys(previous.files),...Object.keys(local)].filter(k=>previous.files[k]?.hash!==local[k]?.hash));
 for(let attempt=0;attempt<30;attempt++){const current=await store.getWithMetadata(manifestKey,{type:'json'});const latest=current?.data||{files:{},active:null};const files={...latest.files};for(const k of changed){if(latest.files[k]?.hash!==previous.files[k]?.hash&&latest.files[k]?.hash!==local[k]?.hash)throw Error('Concurrent edit conflict: '+k);if(local[k])files[k]=local[k];else delete files[k];}const next={...latest,files,active:lane==='author'?active:latest.active};const r=await store.setJSON(manifestKey,next,current?{onlyIfMatch:current.etag}:{onlyIfNew:true});if(r.modified)return {files:local,active:next.active};await sleep(25);}
 throw Error('Storage checkpoint conflict');
}
export function laneFor(route){return /\/professor$/.test(route)?'professor':/\/assessment(open|create|submit)$/.test(route)?'assessment':/\/publish$/.test(route)?'publication':'author';}
const lockKey=lane=>lane==='author'?'workspace/lock':'workspace/lock/'+lane;
export async function acquire(store,id,lane='author',course=null){const key=lockKey(lane),value={id,course,expires:Date.now()+17*60000};const existing=await store.getWithMetadata(key,{type:'json'});if(existing?.data?.expires>Date.now())return false;const r=await store.setJSON(key,value,existing?{onlyIfMatch:existing.etag}:{onlyIfNew:true});return r.modified===true;}
export async function lock(store,lane='author'){const l=await store.get(lockKey(lane),{type:'json'});return l?.expires>Date.now()?l:null;}
export async function release(store,id,lane='author'){const key=lockKey(lane),l=await store.getWithMetadata(key,{type:'json'});if(l?.data?.id===id)await store.setJSON(key,{id:null,expires:0},{onlyIfMatch:l.etag});}
async function renew(store,id,lane){const key=lockKey(lane),l=await store.getWithMetadata(key,{type:'json'});if(l?.data?.id!==id)throw Error('Background job lock expired');const r=await store.setJSON(key,{...l.data,expires:Date.now()+17*60000},{onlyIfMatch:l.etag});if(!r.modified)throw Error('Could not renew job lock');}
export async function invoke(engine,method,route,body){const req=Readable.from(body===undefined?[]:[JSON.stringify(body)]);Object.assign(req,{method,url:route,headers:{host:'127.0.0.1:4177',origin:'http://127.0.0.1:4177','content-type':'application/json'}});let code=500,data={error:'No response'};const res={headersSent:false,writeHead(n){code=n;this.headersSent=true;return this},end(b){data=JSON.parse(String(b));}};await engine.handler(req,res);return {code,data};}
function make(dir,opts){return createEngine({root:opts.root,data:dir,key:opts.key,client:opts.client,heyzineKey:opts.heyzineKey,textModel:opts.textModel,imageModel:opts.imageModel,mock:opts.mock});}
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mc-academy-'));
export async function readState(store,route,opts){const dir=tmp();try{const m=await manifest(store);await hydrate(store,dir,m,false);const result=await invoke(make(dir,opts),'GET',route);const current=await lock(store),active=current&&m.active?.job===current.id?m.active.course:null;const stale=!current&&m.active?.course;const publishing=await lock(store,'publication');const overlay=c=>{if(c?.id&&publishing?.course===c.id)c={...c,publishing:true};if(c?.id===active)return {...c,busy:true};if(c?.id===stale&&!c.error)return {...c,busy:false,error:'Previous background task was interrupted. Resume the unfinished module.'};return c;};if(Array.isArray(result.data)&&['/api/activity','/api/courses'].includes(route))result.data=result.data.map(overlay);else if(/^\/api\/courses\/[0-9a-f-]{36}$/.test(route))result.data=overlay(result.data);else if(route==='/api/status')result.data={...result.data,busy:!!current,online:true};return result;}finally{fs.rmSync(dir,{recursive:true,force:true});}}
export async function asset(store,route,range){let rel=route.replace(/^\/books\//,'').replace(/^\/campus-books\//,'campus-catalogue/');if(!/^([0-9a-f-]{36}\/(cover\.jpg|complete-course\.pdf|chapter-\d+(?:-v2)?\.pdf|chapter-\d+-art-\d+\.jpg)|campus-catalogue\/[0-9a-f-]{36}\/cover\.jpg)$/.test(rel))return response({error:'Not found'},404);const m=await manifest(store),entry=m.files[rel];if(!entry||!entry.size)return response({error:'Not found'},404);const b=await store.get('asset/'+entry.hash,{type:'arrayBuffer'});if(!b)return response({error:'Not found'},404);const headers={'Content-Type':rel.endsWith('.pdf')?'application/pdf':'image/jpeg','Cache-Control':'private, no-store','Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff'};if(range){const match=range.match(/^bytes=(\d*)-(\d*)$/);if(!match||(!match[1]&&!match[2]))return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${b.byteLength}`}});const start=match[1]?Number(match[1]):Math.max(0,b.byteLength-Number(match[2]));const end=match[1]&&match[2]?Math.min(Number(match[2]),b.byteLength-1):b.byteLength-1;if(start>=b.byteLength||end<start)return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${b.byteLength}`}});return new Response(b.slice(start,end+1),{status:206,headers:{...headers,'Content-Range':`bytes ${start}-${end}/${b.byteLength}`,'Content-Length':String(end-start+1)}});}return new Response(b.byteLength>4_000_000?new Blob([b]).stream():b,{headers:{...headers,'Content-Length':String(b.byteLength)}});}
// Explicit publication only. A random capability grants temporary access to one PDF revision.
const exportKey=token=>'heyzine/export/'+token;
export async function exportPdf(store,token,req){
 if(!/^[a-f0-9]{64}$/.test(token)||!['GET','HEAD'].includes(req.method))return response({error:'Not found'},404);
 const ticket=await store.get(exportKey(token),{type:'json'});
 if(!ticket||ticket.expires<=Date.now()||ticket.revoked)return response({error:'Not found'},404);
 const m=await manifest(store),entry=m.files[ticket.rel];
 if(!entry||entry.hash!==ticket.hash)return response({error:'Not found'},404);
 const r=await asset(store,'/books/'+ticket.rel,req.headers.get('range'));
 if(req.method==='HEAD'){await r.body?.cancel();return new Response(null,{status:r.status,headers:r.headers});}
 return r;
}
async function publishPdf(store,engine,m,route,body,opts){
 const courseRoute=route.slice(0,-'/publish'.length),id=courseRoute.split('/').at(-1);
 const fail=(error,code=400)=>({code,data:{error}});
 if(body?.confirmed!==true)return fail('Confirm publication of the complete course.');
 if(!opts.client&&!opts.mock)return fail('Heyzine Client ID is not configured in Netlify.',503);
 const cr=await invoke(engine,'GET',courseRoute);if(cr.code!==200)return cr;
 const c=cr.data;if(c.enrolledFrom||!c.bookPdf||c.modules.filter(x=>x.ready).length!==c.count)return fail('Complete the entire original course before publishing.');

 const rel=id+'/'+c.bookPdf,entry=m.files[rel];if(!entry?.size)return fail('The complete PDF is unavailable.',409);
 // One stable export URL per revision. Recover by exact private note, then poll the same async request.
 const pointer='heyzine/revision/'+sha(rel+':'+entry.hash),attemptKey=pointer+'/attempt';
 let attempt=await store.get(attemptKey,{type:'json'});
 const marker='MetaCourses:'+id+':'+entry.hash;
 const validLink=link=>typeof link==='string'&&/^https:\/\/heyzine\.com\/flip-book\/[a-zA-Z0-9-]+\.html$/.test(link);
 const management=opts.managementFetch||fetch;
 async function manage(endpoint,body){
  const r=await management('https://heyzine.com/api1/'+endpoint,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+opts.heyzineKey,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
  const j=await r.json();if(!r.ok||j?.success===false||j?.error)throw Error('Heyzine '+endpoint+' failed (HTTP '+r.status+').');return j;
 }
 const list=async()=>{const books=await manage('flipbook-list');if(!Array.isArray(books))throw Error('Invalid Heyzine catalogue response.');return books;};
 const simulated=opts.mock&&!opts.managementFetch;
 const finish=async(link,flipId)=>{
  if(!simulated){try{
   let match, catalogue=[];
   for(let n=0;n<4;n++){
    catalogue=await list();
    // The authenticated account is authoritative. Either exact identity is enough;
    // require a unique match and reject conflicting ID/URL matches.
    const candidates=catalogue.filter(x=>(typeof flipId==='string'&&flipId.length>0&&x.id===flipId)||x.links?.base===link);
    if(candidates.length>1)return fail('Heyzine returned conflicting book identities. Check the account dashboard before retrying.',409);
    match=candidates[0];if(match)break;if(n<3)await sleep(opts.mock?1:1500);
   }
   if(!match)return fail('Heyzine converted the PDF, but book '+new URL(link).pathname.split('/').at(-1)+' is absent from the authenticated account catalogue ('+catalogue.length+' books returned). Check that HEYZINE_CLIENT_ID and HEYZINE_API_KEY belong to the same Heyzine account. Normal retry checks the saved conversion only. If you corrected your credentials, use Replace missing Heyzine conversion to submit the existing PDF again.',409);
   if(validLink(match.links?.base))link=match.links.base;
   if(typeof match.id==='string'&&match.id)flipId=match.id;
   await store.setJSON(attemptKey,{...attempt,state:'processed',link,flipId});
   if(opts.heyzineShelf){const shelf=encodeURIComponent(opts.heyzineShelf);const members=()=>manage('bookshelf-flipbooks?id='+shelf);let items=await members();if(!Array.isArray(items))throw Error('Invalid bookshelf response.');if(!items.some(x=>x.id===flipId)){await manage('bookshelf-add',{id:opts.heyzineShelf,flipbook_id:flipId});items=await members();if(!Array.isArray(items)||!items.some(x=>x.id===flipId))throw Error('Bookshelf membership not confirmed.');}}
  }catch(e){return fail('Flipbook created, but library verification failed. Retry the same publication. '+e.message,502);}}
  const result=await invoke(engine,'POST',courseRoute+'/bookstatus',{url:link,message:simulated?'Simulated Heyzine publication.':opts.heyzineShelf?'Published and verified in Heyzine account and bookshelf.':'Published and verified in Heyzine account library.'});
  return result.code>=300?result:{...result,publicationTicket:await store.get(pointer,{type:'text'})};
 };
 let books=[];
 if(!simulated){
  if(!opts.heyzineKey)return fail('Heyzine management key is needed to verify your account library.',503);
  try{books=await list();}catch{return fail('Could not verify the Heyzine catalogue. Check the management key and plan. Your complete PDF is safe.',503);}
  const matches=books.filter(x=>x.private===marker&&Number(x.pages)===Number(c.bookPages)&&validLink(x.links?.base));
  if(matches.length>1)return fail('Multiple Heyzine books match this revision. Check your dashboard before retrying.',409);
  const existing=matches[0]||books.find(x=>x.links?.base===c.bookFlipbook&&validLink(c.bookFlipbook)&&Number(x.pages)===Number(c.bookPages));
  if(existing){await store.setJSON(attemptKey,{...attempt,state:'processed',link:existing.links.base,flipId:existing.id});return finish(existing.links.base,existing.id);}
  if(c.bookFlipbook&&!attempt)return fail('Saved flipbook link is not in this Heyzine account. Check the account and existing link before creating a replacement.',409);
 }
 // A normal retry is verification-only. Replacing a missing conversion requires explicit confirmation and its exact old URL.
 let replace=false;
 if(attempt?.state==='processed'&&validLink(attempt.link)){
  if(body.replaceMissingLink!==attempt.link)return finish(attempt.link,attempt.flipId);
  if(simulated)return finish(attempt.link,attempt.flipId);
  if(books.some(x=>(attempt.flipId&&x.id===attempt.flipId)||x.links?.base===attempt.link))return finish(attempt.link,attempt.flipId);
  replace=true;
 }else if(body.replaceMissingLink)return fail('The saved conversion has changed. Use normal publication retry to check it.',409);
 if(simulated&&c.bookFlipbook)return finish(c.bookFlipbook,'mock.pdf');
 const legacy=attempt&&!attempt.payload;
 if(legacy&&body.retryConfirmed!==true)return fail('Previous conversion not confirmed. Check Heyzine, then use Publish complete book to retry the existing PDF.',409);
 const fresh=replace||!attempt||attempt.state==='failed';
 if(attempt?.state==='failed'&&body.retryConfirmed!==true)return fail('Heyzine reported a failed conversion. Check the dashboard and retry manually.',409);
 if(!simulated&&fresh&&books.length>=opts.heyzineLimit)return fail('Heyzine publication allowance reached. Complete PDF and library edition are safe.',409);
 let origin;try{const u=new URL(opts.siteUrl);if(u.protocol!=='https:'||u.username||u.password)throw Error();origin=u.origin;}catch{return fail('Netlify site URL is unavailable or not HTTPS.',503);}
 let token=await store.get(pointer,{type:'text'});
 if(replace){await store.setJSON(attemptKey+'/history/'+randomUUID(),{...attempt,replacedAt:Date.now()});}
 if(fresh||! /^[a-f0-9]{64}$/.test(token||'')){token=randomBytes(32).toString('hex');await store.set(pointer,token);}
 const ticket={rel,hash:entry.hash,expires:Date.now()+30*60000};await store.setJSON(exportKey(token),ticket);
 const pdf=origin+'/.netlify/functions/api/export/'+token;
 // Preserve the previous request's parameters when retrying a legacy attempt. New attempts carry an exact catalogue marker.
 const request=(!fresh&&attempt?.payload)||{pdf,title:c.plan.title,subtitle:c.plan.subtitle||'Complete course',full_screen:true,prev_next:true,download:false,share:false,page_effect:'book',background_color:'071126',...(!legacy?{private_note:marker}:{})};
 const payload={...request,client_id:opts.client};
 // Verify that the direct PDF URL is publicly retrievable without a pilot session before sending it to Heyzine.
 if(!opts.mock){try{const r=await fetch(request.pdf,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(15000)});if(!r.ok||!r.headers.get('content-type')?.includes('application/pdf'))return fail('Heyzine PDF export check failed (HTTP '+r.status+'). The direct PDF must be accessible without sign-in or redirects.',502);}catch{return fail('The direct PDF export could not be reached. Your complete PDF is safe.',502);}}
 attempt={at:replace?Date.now():(attempt?.at||Date.now()),payload:request,state:'pending'};await store.setJSON(attemptKey,attempt);
 let link,flipId;
 if(opts.mock&&!opts.publishFetch){link='https://heyzine.com/flip-book/mock-publication.html';flipId='mock.pdf';}
 else{
  // Heyzine documents repeated calls with identical parameters as status checks, not new conversions.
  for(let n=0;n<30;n++){
   let r,j;try{r=await (opts.publishFetch||fetch)('https://heyzine.com/api1/async',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});j=await r.json();}catch{return fail('Heyzine did not return a readable response. Retry to check the same conversion; no new textbook is needed.',502);}
   if(j?.state==='failed'){await store.setJSON(attemptKey,{...attempt,state:'failed'});return fail('Heyzine reported that conversion failed (HTTP '+r.status+'). Check Heyzine before retrying.',502);}
   if(!r.ok||j?.error||j?.success===false)return fail('Heyzine rejected the conversion request (HTTP '+r.status+'). Check the Client ID, API access and account allowance. Retrying checks the same request.',502);
   if(j?.state==='processed'&&validLink(j.url)){link=j.url;flipId=j.id;break;}
   if(j?.state!=='started')return fail('Heyzine returned an unexpected conversion status. Check your dashboard, then retry the same request.',502);
   if(n<29)await sleep(opts.mock?1:4000);
  }
 }
 if(!validLink(link))return fail('Heyzine conversion is still pending. Use Publish complete book to check the same request again.',409);
 await store.setJSON(attemptKey,{...attempt,state:'processed',link,flipId});
 return finish(link,flipId);
}
export function allowedMutation(route){return /^\/api\/(courses|inspire|check|campus\/enroll|courses\/[0-9a-f-]{36}\/(refine|approve|addintro|generate|redesigncover|rename|share|withdraw|retypeset|attach|bookattach|completebook|publish|professor|assessmentopen|assessmentcreate|assessmentsubmit))$/.test(route);}
export function allowedRead(route){return /^\/api\/(status|activity|campus|courses|courses\/[0-9a-f-]{36}(\/knowledgemap)?)$/.test(route);}
export async function runJob(store,{id,route,body,step=0},opts){
 if(!idOK(id)||!allowedMutation(route)||!Number.isInteger(step)||step<0||step>30)return;
 const lane=laneFor(route);if((await lock(store,lane))?.id!==id)return;
 const claim=await store.setJSON('claim/'+id+'/'+step,{at:Date.now()},{onlyIfNew:true});if(!claim.modified)return;
 const dir=tmp();let m=await manifest(store),handedOff=false;
 try{
  await hydrate(store,dir,m,true);const engine=make(dir,opts);const courseId=route.match(/\/courses\/([0-9a-f-]{36})\//)?.[1];const courseRoute=courseId?'/api/courses/'+courseId:null;
  let result;
  if(lane==='publication'){
   if(body?.confirmed!==true){await store.setJSON('result/'+id,{code:400,data:{error:'Confirm complete textbook publication.'}});return;}
   // Older complete courses may not yet have their combined textbook.
   let c=(await invoke(engine,'GET',courseRoute)).data;
   if(!c.bookPdf&&c.approved&&c.modules?.filter(x=>x.ready).length===c.count){const assembled=await invoke(engine,'POST',courseRoute+'/completebook',{});if(assembled.code>=300)result=assembled;else {m=await checkpoint(store,dir,m,null,lane);c=assembled.data;}}
   if(!result)result=await publishPdf(store,engine,m,route,body,opts);
   if(result.code>=300&&c.bookPdf)await invoke(engine,'POST',courseRoute+'/bookstatus',{message:result.data.error});
  }else result=await invoke(engine,'POST',route,body);
  const active=()=>{const course=engine.jobs.keys().next().value||(lane==='author'&&courseId&&['approve','generate','completebook'].includes(route.split('/').at(-1))&&result.code<300?courseId:null);return course?{job:id,course}:null};
  m=await checkpoint(store,dir,m,active(),lane);
  if(result.publicationTicket){await store.setJSON(exportKey(result.publicationTicket),{revoked:true,expires:0});delete result.publicationTicket;}
  if(step===0)await store.setJSON('result/'+id,result);
  while(engine.jobs.size){await Promise.race([Promise.allSettled([...engine.jobs.values()]),sleep(2000)]);m=await checkpoint(store,dir,m,active(),lane);}
  m=await checkpoint(store,dir,m,active(),lane);
  if(lane==='author'&&courseId&&result.code<300&&['approve','generate'].includes(route.split('/').at(-1))){
   const c=(await invoke(engine,'GET',courseRoute)).data;
   if(c.fullCourse&&!c.error){const nums=[...(c.plan.intro?[0]:[]),...c.plan.chapters.map((_,i)=>i+1)];const next=nums.find(n=>!c.modules.some(x=>x.number===n&&x.ready));
    if(next!==undefined){const payload={id,route:courseRoute+'/generate',body:{number:next},step:step+1};await renew(store,id,lane);if(opts.dispatch){await opts.dispatch(payload);handedOff=true;}else{handedOff=true;await runJob(store,payload,opts);}return;}
    const book=await invoke(engine,'POST',courseRoute+'/completebook',{});m=await checkpoint(store,dir,m,null,lane);
    if(book.code>=300)throw Error(book.data.error);

    return;
   }
  }
  if(lane==='author')m=await checkpoint(store,dir,m,null,lane);
 }catch(e){console.error('Pilot job failed:',e?.message);if(step===0)await store.setJSON('result/'+id,{code:500,data:{error:'Cloud task failed. Check engine activity and retry unfinished work.'}});}
 finally{fs.rmSync(dir,{recursive:true,force:true});if(!handedOff)await release(store,id,lane);}
}
export function options(env=process.env){return {siteUrl:env.URL||'https://metacourses.academy',root:[process.cwd(),path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),'/var/task'].find(p=>fs.existsSync(path.join(p,'public/assets/demo-cover.jpg')))||process.cwd(),key:env.OPENAI_API_KEY||'',client:env.HEYZINE_CLIENT_ID||'',heyzineKey:env.HEYZINE_API_KEY||'',heyzineShelf:env.HEYZINE_BOOKSHELF_ID||'',heyzineLimit:Number(env.HEYZINE_MAX_BOOKS)||5,textModel:env.OPENAI_TEXT_MODEL||'gpt-6.2-astra',imageModel:env.OPENAI_IMAGE_MODEL||'gpt-image-1.5',mock:false};}
export const newJobId=()=>randomUUID();
