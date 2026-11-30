import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {acquire,lock,runJob,readState,asset,manifest,login,validSession,newJobId,allowedMutation,options,exportPdf,laneFor} from './bridge.mjs';
class MemoryStore { map=new Map();async get(k,{type}={}){const v=this.map.get(k);if(!v)return null;return type==='json'?JSON.parse(v.data):type==='arrayBuffer'?Uint8Array.from(v.data).buffer:v.data;}async getWithMetadata(k,o){const v=this.map.get(k);return v?{data:await this.get(k,o),etag:v.etag}:null;}async setJSON(k,v,o){return this.set(k,JSON.stringify(v),o)}async set(k,v,o={}){const old=this.map.get(k);if(o.onlyIfNew&&old||o.onlyIfMatch&&o.onlyIfMatch!==old?.etag)return {modified:false};const data=typeof v==='string'?v:Uint8Array.from(v);const etag=createHash('sha256').update(data).digest('hex');this.map.set(k,{data,etag});return {modified:true,etag};}}
const opts={...options(),mock:true};
test('private pilot session is signed, expires and rejects other codes',async()=>{const req=new Request('https://metacourses.academy/api/login');const code='a-long-random-pilot-code-12345';assert.equal(login(req,code,{code:'wrong'}).status,401);const res=login(req,code,{code});const cookie=res.headers.get('set-cookie').split(';')[0];assert.equal(validSession(new Request(req.url,{headers:{cookie}}),code),true);assert.equal(validSession(new Request(req.url,{headers:{cookie}}),'different-very-long-secret'),false);assert.equal(validSession(req,code),false);});

const task=async(store,route,body,o=opts)=>{const id=newJobId(),lane=laneFor(route);assert.equal(await acquire(store,id,lane,route.match(/courses\/([^/]+)\//)?.[1]||null),true);await runJob(store,{id,route,body},o);const r=await store.get('result/'+id,{type:'json'});assert.equal(await lock(store,lane),null);return r;};
test('full course assembles one native PDF, shares a complete library edition, and never contacts Heyzine even with legacy consent',async()=>{
 const store=new MemoryStore();let calls=0;const o={...opts,client:'old-client',publishFetch:async()=>{calls++;throw Error('Must not call Heyzine');}};
 const {data:c}=await task(store,'/api/courses',{topic:'Futurism',goal:'Understand futures studies',level:'Complete beginner',count:3,artCount:1},o);const r='/api/courses/'+c.id;
 assert.equal((await task(store,r+'/approve',{},o)).code,400);assert.equal((await task(store,r+'/approve',{confirmed:true,libraryConsent:true,heyzineConsent:true},o)).code,202);
 const finished=(await readState(store,r,o)).data;assert.equal(finished.modules.filter(m=>m.ready).length,4);assert.equal(finished.bookPdf,'complete-course.pdf');assert.equal(calls,0);assert.equal(finished.bookFlipbook,undefined);
 const pdf=await asset(store,'/books/'+c.id+'/complete-course.pdf');assert.equal(pdf.status,200);const b=Buffer.from(await pdf.arrayBuffer());assert.equal(b.subarray(0,4).toString(),'%PDF');assert.ok(b.toString('latin1').includes('MODULE 03'));assert.ok(b.toString('latin1').includes('MODULE 00'));assert.ok(finished.bookPages>4);assert.equal((await asset(store,'/books/'+c.id+'/course.json')).status,404);
 const range=await asset(store,'/books/'+c.id+'/complete-course.pdf','bytes=0-31');assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,32);
 const campus=(await readState(store,'/api/campus',o)).data;const pub=campus.find(x=>x.id===finished.campusPublication);assert.equal(pub.chapters.length,4);assert.equal(pub.bookPdf,finished.bookPdf);assert.equal(pub.reviewed,false);const enrolled=await task(store,'/api/campus/enroll',{id:pub.id},o);assert.equal(enrolled.data.bookPdf,'complete-course.pdf');assert.equal(calls,0);assert.equal(allowedMutation(r+'/publish'),true);
});
test('independent faculty and assessment locks work during authorship; saved assessment survives continuation',async()=>{
 const store=new MemoryStore();const {data:c}=await task(store,'/api/courses',{topic:'Mathematics',goal:'Learn concepts',level:'Complete beginner',count:3,artCount:0});const r='/api/courses/'+c.id;let next;const o={...opts,dispatch:async payload=>{next=payload;}};const id=newJobId();assert.equal(await acquire(store,id,'author',c.id),true);await runJob(store,{id,route:r+'/approve',body:{confirmed:true,libraryConsent:false,heyzineConsent:false}},o);assert.equal(next.step,1);await runJob(store,next,o);assert.equal(next.step,2);assert.equal((await readState(store,r,o)).data.busy,true);
 const prof=await task(store,r+'/professor',{question:'What is this topic?',number:0},o);assert.ok(prof.data.reply,JSON.stringify(prof));const a=await task(store,r+'/assessmentcreate',{number:0,confirmed:true},o);assert.equal(a.data.questions.length,4);assert.equal(await acquire(store,newJobId(),'author'),false);
 for(let i=0;i<3;i++)await runJob(store,next,o);assert.equal(await lock(store),null);const done=(await readState(store,r,o)).data;assert.equal(done.modules.filter(m=>m.ready).length,4);assert.equal(done.bookFlipbook,undefined);assert.equal((await readState(store,'/api/campus',o)).data.length,1);const saved=await task(store,r+'/assessmentopen',{number:0},o);assert.equal(saved.data.id,a.data.id);
});
test('existing complete PDF stays readable and legacy link can be retained without conversion',async()=>{
 const store=new MemoryStore();const {data:c}=await task(store,'/api/courses',{topic:'Futurism',goal:'Understand futures studies',level:'Complete beginner',count:3,artCount:0});const r='/api/courses/'+c.id;
 await task(store,r+'/approve',{confirmed:true,libraryConsent:true,heyzineConsent:false});
 const before=(await manifest(store)).files[c.id+'/complete-course.pdf'].hash;
 assert.equal((await task(store,r+'/bookattach',{url:'https://heyzine.com/flip-book/legacy.html'})).code,202);
 assert.equal((await readState(store,r,opts)).data.bookFlipbook,'https://heyzine.com/flip-book/legacy.html');
 assert.equal((await manifest(store)).files[c.id+'/complete-course.pdf'].hash,before);
});
test('explicit Heyzine publication verifies account, adds configured bookshelf, and never reconverts on repeat',async()=>{
 const store=new MemoryStore();const {data:c}=await task(store,'/api/courses',{topic:'Futurism',goal:'Understand futures studies',level:'Complete beginner',count:3,artCount:0});const r='/api/courses/'+c.id;
 await task(store,r+'/approve',{confirmed:true,libraryConsent:true});const before=(await readState(store,r,opts)).data;
 let conversions=0,adds=0,books=[],members=[],payload;
 const book={id:'test-id.pdf',pages:before.bookPages,links:{base:'https://heyzine.com/flip-book/test-id.html'}};
 const o={...opts,client:'client',heyzineKey:'key',heyzineShelf:'shelf-id',heyzineLimit:1,managementFetch:async(url,req)=>{assert.equal(req.headers.Authorization,'Bearer key');if(url.endsWith('/flipbook-list'))return Response.json(books);if(url.endsWith('/bookshelf-flipbooks?id=shelf-id'))return Response.json(members);if(url.endsWith('/bookshelf-add')){assert.deepEqual(JSON.parse(req.body),{id:'shelf-id',flipbook_id:book.id});adds++;members=[book];return Response.json({success:true});}throw Error(url);},publishFetch:async(url,req)=>{conversions++;payload=JSON.parse(req.body);assert.equal(payload.client_id,'client');if(conversions===1)return Response.json({state:'started'});books=[{...book,private:payload.private_note}];return Response.json({state:'processed',id:book.id,url:book.links.base});}};
 assert.equal((await task(store,r+'/publish',{},o)).code,400);
 let result=await task(store,r+'/publish',{confirmed:true},o);assert.equal(result.code,202,JSON.stringify(result));assert.equal(conversions,2);assert.equal(adds,1);
 let done=(await readState(store,r,opts)).data;assert.equal(done.bookFlipbook,book.links.base);assert.match(done.publicationStatus,/verified/);assert.equal((await exportPdf(store,payload.pdf.split('/').at(-1),new Request(payload.pdf))).status,404);
 result=await task(store,r+'/publish',{confirmed:true},o);assert.equal(result.code,202);assert.equal(conversions,2);assert.equal(adds,1);
});
test('conversion link alone is not a publication success; retry verifies the saved conversion without spending another allowance',async()=>{
 const store=new MemoryStore();const {data:c}=await task(store,'/api/courses',{topic:'Futurism',goal:'Understand futures studies',level:'Complete beginner',count:3,artCount:0});const r='/api/courses/'+c.id;
 await task(store,r+'/approve',{confirmed:true,libraryConsent:true});const before=(await readState(store,r,opts)).data;let calls=0,books=[],marker;
 const url='https://heyzine.com/flip-book/pending.html';const o={...opts,client:'client',heyzineKey:'key',managementFetch:async()=>Response.json(books),publishFetch:async(u,req)=>{calls++;marker=JSON.parse(req.body).private_note;return Response.json({state:'processed',id:'pending.pdf',url});}};
 const first=await task(store,r+'/publish',{confirmed:true},o);assert.equal(first.code,409);assert.equal((await readState(store,r,opts)).data.bookFlipbook,undefined);
 books=[{id:'pending.pdf',private:marker,pages:before.bookPages,links:{base:url}}];const second=await task(store,r+'/publish',{confirmed:true},o);assert.equal(second.code,202);assert.equal(calls,1);assert.equal((await readState(store,r,opts)).data.bookFlipbook,url);
});
test('account verification accepts exact book ID even when the catalogue link differs',async()=>{
 const store=new MemoryStore();const {data:c}=await task(store,'/api/courses',{topic:'Futurism',goal:'Understand futures studies',level:'Complete beginner',count:3,artCount:0});const r='/api/courses/'+c.id;
 await task(store,r+'/approve',{confirmed:true,libraryConsent:true});let calls=0,books=[];
 const id='same-id.pdf',url='https://heyzine.com/flip-book/initial.html',canonical='https://heyzine.com/flip-book/canonical.html';
 const o={...opts,client:'client',heyzineKey:'key',managementFetch:async()=>Response.json(books),publishFetch:async()=>{calls++;books=[{id,links:{base:canonical}}];return Response.json({state:'processed',id,url});}};
 const result=await task(store,r+'/publish',{confirmed:true},o);assert.equal(result.code,202,JSON.stringify(result));assert.equal((await readState(store,r,opts)).data.bookFlipbook,canonical);
 assert.equal((await task(store,r+'/publish',{confirmed:true},o)).code,202);assert.equal(calls,1);
});
test('account verification accepts exact book link when the conversion ID is absent',async()=>{
 const store=new MemoryStore();const {data:c}=await task(store,'/api/courses',{topic:'Futurism',goal:'Understand futures studies',level:'Complete beginner',count:3,artCount:0});const r='/api/courses/'+c.id;
 await task(store,r+'/approve',{confirmed:true,libraryConsent:true});let calls=0,books=[];
 const url='https://heyzine.com/flip-book/identity.html';
 const o={...opts,client:'client',heyzineKey:'key',managementFetch:async()=>Response.json(books),publishFetch:async()=>{calls++;books=[{id:'actual-id.pdf',links:{base:url}}];return Response.json({state:'processed',url});}};
 assert.equal((await task(store,r+'/publish',{confirmed:true},o)).code,202);assert.equal((await readState(store,r,opts)).data.bookFlipbook,url);
 assert.equal((await task(store,r+'/publish',{confirmed:true},o)).code,202);assert.equal(calls,1);
});
test('explicit replacement of absent conversion uses a new export URL and corrected Client ID, preserves PDF and verifies new book',async()=>{
 const store=new MemoryStore();const {data:c}=await task(store,'/api/courses',{topic:'Futurism',goal:'Understand futures studies',level:'Complete beginner',count:3,artCount:0});const r='/api/courses/'+c.id;
 await task(store,r+'/approve',{confirmed:true,libraryConsent:true});const before=(await manifest(store)).files[c.id+'/complete-course.pdf'].hash;let books=[],requests=[];
 const old='https://heyzine.com/flip-book/old.html',fresh='https://heyzine.com/flip-book/new.html';
 const o={...opts,client:'old-client',heyzineKey:'key',managementFetch:async()=>Response.json(books),publishFetch:async(u,req)=>{const p=JSON.parse(req.body);requests.push(p);if(p.client_id==='old-client')return Response.json({state:'processed',id:'old.pdf',url:old});books=[{id:'new.pdf',links:{base:fresh}}];return Response.json({state:'processed',id:'new.pdf',url:fresh});}};
 assert.equal((await task(store,r+'/publish',{confirmed:true},o)).code,409);
 const corrected={...o,client:'corrected-client'};
 assert.equal((await task(store,r+'/publish',{confirmed:true},corrected)).code,409);assert.equal(requests.length,1);
 assert.equal((await task(store,r+'/publish',{confirmed:true,replaceMissingLink:old},corrected)).code,202);assert.equal(requests.length,2);assert.notEqual(requests[0].pdf,requests[1].pdf);assert.equal(requests[1].client_id,'corrected-client');
 assert.equal((await readState(store,r,opts)).data.bookFlipbook,fresh);assert.equal((await manifest(store)).files[c.id+'/complete-course.pdf'].hash,before);
 assert.equal((await task(store,r+'/publish',{confirmed:true,replaceMissingLink:old},corrected)).code,202);assert.equal(requests.length,2);
});
