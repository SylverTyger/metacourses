import {getStore} from '@netlify/blobs';
import {queuedJobs,options,laneFor,acquire,release,newJobId,sign} from '../../cloud/bridge.mjs';
export default async function handler(){
 const code=process.env.PILOT_ACCESS_CODE||'';if(code.length<20||!process.env.URL)return;
 const store=getStore({name:'academy-pilot-v1',consistency:'strong'});const opts=options();
 for(const task of await queuedJobs(store,opts)){const lane=laneFor(task.route),id=newJobId();if(!await acquire(store,id,lane))continue;const payload=JSON.stringify({...task,id,lane});try{const r=await fetch(new URL('/.netlify/functions/worker-background',process.env.URL),{method:'POST',headers:{'content-type':'application/json','x-mc-worker':sign(code,'worker:'+payload)},body:payload,signal:AbortSignal.timeout(8000)});if(r.status!==202)throw Error('Worker not accepted');}catch(e){console.error('Queue dispatch failed',lane,e.message);await release(store,id,lane);}}
}
export const config={schedule:'* * * * *'};
