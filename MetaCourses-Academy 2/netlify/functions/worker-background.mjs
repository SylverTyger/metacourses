import {getStore} from '@netlify/blobs';
import {sign,runJob,options} from '../../cloud/bridge.mjs';
import {timingSafeEqual} from 'node:crypto';
export default async function handler(req){const code=process.env.PILOT_ACCESS_CODE||'';if(code.length<20||req.method!=='POST')return;const payload=await req.text();if(payload.length>43000)return;const actual=Buffer.from(req.headers.get('x-mc-worker')||'');const expected=Buffer.from(sign(code,'worker:'+payload));if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return;const store=getStore({name:'academy-pilot-v1',consistency:'strong'});await runJob(store,JSON.parse(payload),options());}
export const config={background:true};
