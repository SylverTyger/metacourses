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
