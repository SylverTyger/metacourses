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
async function checkpoint(store,dir,previous,active){const files={};for(const rel of walk(dir)){const b=fs.readFileSync(path.join(dir,rel)),hash=sha(b);if(rel.endsWith('.json'))files[rel]={hash,text:b.toString('utf8')};else{files[rel]={hash,size:b.length};if(previous.files[rel]?.hash!==hash){await store.set('asset/'+hash,new Uint8Array(b),{onlyIfNew:true});}}}const next={files,active};if(JSON.stringify(next)!==JSON.stringify(previous))await store.setJSON(manifestKey,next);return next;}
export async function acquire(store,id){const value={id,expires:Date.now()+17*60000};const existing=await store.getWithMetadata('workspace/lock',{type:'json'});if(existing?.data?.expires>Date.now())return false;const r=await store.setJSON('workspace/lock',value,existing?{onlyIfMatch:existing.etag}:{onlyIfNew:true});return r.modified===true;}
export async function lock(store){const l=await store.get('workspace/lock',{type:'json'});return l?.expires>Date.now()?l:null;}
export async function release(store,id){const l=await store.getWithMetadata('workspace/lock',{type:'json'});if(l?.data?.id===id)await store.setJSON('workspace/lock',{id:null,expires:0},{onlyIfMatch:l.etag});}
export async function invoke(engine,method,route,body){const req=Readable.from(body===undefined?[]:[JSON.stringify(body)]);Object.assign(req,{method,url:route,headers:{host:'127.0.0.1:4177',origin:'http://127.0.0.1:4177','content-type':'application/json'}});let code=500,data={error:'No response'};const res={headersSent:false,writeHead(n){code=n;this.headersSent=true;return this},end(b){data=JSON.parse(String(b));}};await engine.handler(req,res);return {code,data};}
function make(dir,opts){return createEngine({root:opts.root,data:dir,key:opts.key,client:opts.client,heyzineKey:opts.heyzineKey,textModel:opts.textModel,imageModel:opts.imageModel,mock:opts.mock});}
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mc-academy-'));
export async function readState(store,route,opts){const dir=tmp();try{const m=await manifest(store);await hydrate(store,dir,m,false);const result=await invoke(make(dir,opts),'GET',route);const current=await lock(store),active=current&&m.active?.job===current.id?m.active.course:null;const stale=!current&&m.active?.course;const overlay=c=>{if(c?.id===active)return {...c,busy:true};if(c?.id===stale&&!c.error)return {...c,busy:false,error:'Previous background task was interrupted. Resume the unfinished module.'};return c;};if(Array.isArray(result.data)&&['/api/activity','/api/courses'].includes(route))result.data=result.data.map(overlay);else if(/^\/api\/courses\/[0-9a-f-]{36}$/.test(route))result.data=overlay(result.data);else if(route==='/api/status')result.data={...result.data,busy:!!current,online:true};return result;}finally{fs.rmSync(dir,{recursive:true,force:true});}}
export async function asset(store,route,range){let rel=route.replace(/^\/books\//,'').replace(/^\/campus-books\//,'campus-catalogue/');if(!/^([0-9a-f-]{36}\/(cover\.jpg|chapter-\d+(?:-v2)?\.pdf|chapter-\d+-art-\d+\.jpg)|campus-catalogue\/[0-9a-f-]{36}\/cover\.jpg)$/.test(rel))return response({error:'Not found'},404);const m=await manifest(store),entry=m.files[rel];if(!entry||!entry.size)return response({error:'Not found'},404);const b=await store.get('asset/'+entry.hash,{type:'arrayBuffer'});if(!b)return response({error:'Not found'},404);const headers={'Content-Type':rel.endsWith('.pdf')?'application/pdf':'image/jpeg','Cache-Control':'private, no-store','Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff'};if(range){const match=range.match(/^bytes=(\d*)-(\d*)$/);if(!match||(!match[1]&&!match[2]))return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${b.byteLength}`}});const start=match[1]?Number(match[1]):Math.max(0,b.byteLength-Number(match[2]));const end=match[1]&&match[2]?Math.min(Number(match[2]),b.byteLength-1):b.byteLength-1;if(start>=b.byteLength||end<start)return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${b.byteLength}`}});return new Response(b.slice(start,end+1),{status:206,headers:{...headers,'Content-Range':`bytes ${start}-${end}/${b.byteLength}`,'Content-Length':String(end-start+1)}});}return new Response(b.byteLength>4_000_000?new Blob([b]).stream():b,{headers:{...headers,'Content-Length':String(b.byteLength)}});}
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
 if(body?.confirmed!==true||!Number.isInteger(body.number)||body.number<0)return fail('Confirm publication of a finished module.');
 if(!opts.client&&!opts.mock)return fail('Heyzine Client ID is not configured in Netlify.',503);
 const cr=await invoke(engine,'GET',courseRoute);if(cr.code!==200)return cr;
 const c=cr.data,unit=c.modules?.find(x=>x.number===body.number&&x.ready);
 if(c.enrolledFrom||!unit||!/^chapter-\d+(?:-v2)?\.pdf$/.test(unit.pdf||''))return fail('Choose a finished module from your own course.');
 if(unit.flipbook)return {code:200,data:c};
 const rel=id+'/'+unit.pdf,entry=m.files[rel];if(!entry?.size)return fail('The saved PDF is unavailable.',409);
 let origin;try{const u=new URL(opts.siteUrl);if(u.protocol!=='https:'||u.username||u.password)throw Error();origin=u.origin;}catch{return fail('Netlify site URL is unavailable or not HTTPS.',503);}
 const pointer='heyzine/revision/'+sha(rel+':'+entry.hash);
 let token=await store.get(pointer,{type:'text'});if(!/^[a-f0-9]{64}$/.test(token||'')){token=randomBytes(32).toString('hex');await store.set(pointer,token);}
 const ticket={rel,hash:entry.hash,expires:Date.now()+30*60000};await store.setJSON(exportKey(token),ticket);
 const pdf=origin+'/.netlify/functions/api/export/'+token;
 const payload={pdf,client_id:opts.client,title:c.plan.title,subtitle:`Module ${unit.number} — ${unit.title}`,full_screen:true,prev_next:true,download:false,share:false,page_effect:'book',background_color:'071126'};
 let link;
 try{
  if(opts.mock&&!opts.publishFetch){link='https://heyzine.com/flip-book/mock-publication.html';}
  else{const r=await (opts.publishFetch||fetch)('https://heyzine.com/api1/rest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(240000)});const j=await r.json();if(!r.ok||j.error||j.success===false)throw Error('Provider rejected conversion');link=j.url;}
  if(typeof link!=='string'||!/^https:\/\/heyzine\.com\/flip-book\/[a-zA-Z0-9-]+\.html$/.test(link))throw Error('Missing supported flipbook link');
 }catch{return fail('Heyzine conversion was not confirmed. Your PDF is safe. Check your Heyzine dashboard before retrying; an earlier request may have created a flipbook.',502);}
 const result=await invoke(engine,'POST',courseRoute+'/attach',{number:unit.number,url:link});
 if(result.code>=300)return result;
 return {...result,publicationTicket:token};
}
export function allowedMutation(route){return /^\/api\/(courses|inspire|check|campus\/enroll|courses\/[0-9a-f-]{36}\/(refine|approve|addintro|generate|redesigncover|rename|share|withdraw|retypeset|attach|publish|professor|assessmentopen|assessmentcreate|assessmentsubmit))$/.test(route);}
export function allowedRead(route){return /^\/api\/(status|activity|campus|courses|courses\/[0-9a-f-]{36}(\/knowledgemap)?)$/.test(route);}
export async function runJob(store,{id,route,body},opts){if(!idOK(id)||!allowedMutation(route))return;if((await lock(store))?.id!==id)return;const claim=await store.setJSON('claim/'+id,{at:Date.now()},{onlyIfNew:true});if(!claim.modified)return;const dir=tmp();let m=await manifest(store);try{await hydrate(store,dir,m,true);const engine=make(dir,opts);const result=route.endsWith('/publish')?await publishPdf(store,engine,m,route,body,opts):await invoke(engine,'POST',route,body);const active=()=>{const course=engine.jobs.keys().next().value;return course?{job:id,course}:null};m=await checkpoint(store,dir,m,active());if(result.publicationTicket){await store.setJSON(exportKey(result.publicationTicket),{revoked:true,expires:0});delete result.publicationTicket;}await store.setJSON('result/'+id,result);while(engine.jobs.size){await Promise.race([Promise.allSettled([...engine.jobs.values()]),sleep(2000)]);m=await checkpoint(store,dir,m,active());}m=await checkpoint(store,dir,m,null);}catch(e){console.error('Pilot job failed:',e?.message);await store.setJSON('result/'+id,{code:500,data:{error:'Cloud task failed. Check engine activity and retry unfinished work.'}});}finally{fs.rmSync(dir,{recursive:true,force:true});await release(store,id);}}
export function options(env=process.env){return {siteUrl:env.URL||'https://metacourses.academy',root:[process.cwd(),path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),'/var/task'].find(p=>fs.existsSync(path.join(p,'public/assets/demo-cover.jpg')))||process.cwd(),key:env.OPENAI_API_KEY||'',client:env.HEYZINE_CLIENT_ID||'',heyzineKey:env.HEYZINE_API_KEY||'',textModel:env.OPENAI_TEXT_MODEL||'gpt-6.2-astra',imageModel:env.OPENAI_IMAGE_MODEL||'gpt-image-1.5',mock:false};}
export const newJobId=()=>randomUUID();
