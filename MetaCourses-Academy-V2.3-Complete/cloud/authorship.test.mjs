import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createEngine} from './engine.mjs';
import {invoke} from './bridge.mjs';

test('invalid first draft pauses; valid draft survives bad editorial response; resume only reviews and publishes', async t=>{
 const root=process.cwd(),data=fs.mkdtempSync(path.join(os.tmpdir(),'mc-author-test-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const id='12345678-1234-1234-1234-123456789abc',dir=path.join(data,id);fs.mkdirSync(dir);
 const research={notes:'Saved evidence',sources:[{title:'Test source',url:'https://example.com/'}]};
 const c={id,created:new Date().toISOString(),brief:{topic:'Example',level:'Advanced',goal:'Understand'},count:3,artCount:0,approved:true,stage:'research',mock:false,plan:{title:'Example',chapters:[{title:'Module one',description:'Example'},{title:'Module two',description:'Example'},{title:'Module three',description:'Example'}]},modules:[{number:1,title:'Module one',research,ready:false}]};
 const file=path.join(dir,'course.json');fs.writeFileSync(file,JSON.stringify(c));
 const valid={intro:'An explanation',objectives:['One','Two'],sections:Array.from({length:4},(_,i)=>({title:'Section '+i,paragraphs:['A valid explanatory paragraph.'],example:'',practice:'',answer:'',diagram:null})),takeaways:['One','Two'],questions:['One?','Two?']};
 const responses=[{},valid,{editorial_notes:'Not a full chapter'},{chapter:valid}];let calls=[];
 t.mock.method(globalThis,'fetch',async(url,opts)=>{assert.equal(url,'https://api.openai.com/v1/responses');const payload=JSON.parse(opts.body);assert.equal(payload.text.format.type,'json_schema');assert.equal(payload.text.format.strict,true);assert.deepEqual(payload.text.format.schema.required,['intro','objectives','sections','takeaways','questions']);calls.push(payload.input.includes('FINAL EDITORIAL GATE')?'review':'author');return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(responses.shift())}]}]});});
 const run=async()=>{const engine=createEngine({root,data,key:'fake-test-key',mock:false});const r=await invoke(engine,'POST','/api/courses/'+id+'/generate',{number:1});assert.equal(r.code,202);await Promise.all([...engine.jobs.values()]);return JSON.parse(fs.readFileSync(file));};
 let state=await run();assert.match(state.error,/first draft incomplete: usable sections 0\/4/);assert.deepEqual(state.modules[0].research,research);assert.equal(state.modules[0].draft,undefined);
 state=await run();assert.match(state.error,/editorial revision incomplete/);assert.ok(state.modules[0].draft);assert.deepEqual(state.modules[0].research,research);assert.equal(state.modules[0].ready,false);
 state=await run();assert.equal(state.error,'');assert.equal(state.modules[0].ready,true);assert.equal(state.modules[0].draft,undefined);assert.ok(state.modules[0].manuscript);assert.ok(fs.existsSync(path.join(dir,'chapter-1.pdf')));assert.deepEqual(calls,['author','author','review','review']);
});

test('Renaissance one-module trial uses cited research, one GPT-5.4 mini manuscript call, timings and a complete PDF', async t=>{
 const root=process.cwd(),data=fs.mkdtempSync(path.join(os.tmpdir(),'mc-renaissance-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const plan={title:'The Architecture of Bliss',subtitle:'A trial',overview:'A standalone module',chapters:[{title:'The nature of bliss',description:'Explain valence and arousal.'}]};
 const valid={intro:'An explanation of bliss.',objectives:['One','Two'],sections:Array.from({length:4},(_,i)=>({title:'Section '+i,paragraphs:['A valid explanatory paragraph.'],example:'',practice:'',answer:'',diagram:null})),takeaways:['One','Two'],questions:['One?','Two?']};
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');const payload=JSON.parse(opts.body);calls.push(payload);
  const research=!!payload.tools;const content=research?{type:'output_text',text:'Evidence [1]',annotations:[{type:'url_citation',title:'Example evidence',url:'https://example.com/'}]}:{type:'output_text',text:JSON.stringify(payload.text.format.type==='json_schema'?valid:plan)};
  return Response.json({status:'completed',output:[{type:'message',content:[content]}]});
 });
 const engine=createEngine({root,data,key:'fake-test-key',textModel:'standard-test-model'});
 const wait=async()=>{await Promise.all([...engine.jobs.values()]);};
 const newCourse=await invoke(engine,'POST','/api/courses',{topic:'The Architecture of Bliss',goal:'Understand the nature of bliss',level:'Advanced',count:1,artCount:0,authorMode:'renaissance'});assert.equal(newCourse.code,202);await wait();
 const id=newCourse.data.id,route='/api/courses/'+id;
 let c=(await invoke(engine,'GET',route)).data;assert.equal(c.count,1);assert.equal(c.plan.intro,undefined);assert.equal(c.authorMode,'renaissance');
 assert.equal((await invoke(engine,'POST',route+'/approve',{confirmed:true,libraryConsent:false})).code,202);
 assert.equal((await invoke(engine,'POST',route+'/generate',{number:1})).code,202);await wait();
 c=(await invoke(engine,'GET',route)).data;assert.equal(c.error,'');assert.equal(c.modules[0].ready,true);assert.equal(c.modules[0].production.authorModel,'gpt-5.4-mini');assert.ok(Number.isFinite(c.modules[0].production.authorMs));assert.ok(Number.isFinite(c.modules[0].production.researchMs));
 assert.equal(calls.length,3);assert.equal(calls[0].model,'standard-test-model');assert.equal(calls[1].model,'standard-test-model');assert.equal(calls[2].model,'gpt-5.4-mini');assert.deepEqual(calls[2].reasoning,{effort:'none'});assert.equal(calls[2].text.format.strict,true);assert.ok(calls[2].input.startsWith('Make It Interesting to Read.'));assert.ok(calls[2].input.endsWith('Make It Interesting to Read.'));
 assert.equal((await invoke(engine,'POST',route+'/completebook',{})).code,202);c=(await invoke(engine,'GET',route)).data;assert.equal(c.bookPdf,'complete-course.pdf');assert.ok(fs.existsSync(path.join(data,id,c.bookPdf)));assert.equal(c.campusPublication,undefined);
});
