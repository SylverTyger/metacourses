import {getStore} from '@netlify/blobs';
import {response,sign,validSession,login,acquire,release,lock,readState,asset,allowedMutation,allowedRead,options,newJobId,exportPdf,laneFor} from '../../cloud/bridge.mjs';
export default async function handler(req,context){try{
 const code=process.env.PILOT_ACCESS_CODE||'';const u=new URL(req.url);let route=u.pathname;if(route.startsWith('/.netlify/functions/api/')){route=route.slice('/.netlify/functions/api'.length);if(!route.startsWith('/books/')&&!route.startsWith('/campus-books/'))route='/api'+route;}

 if(req.method==='POST'){if(req.headers.get('origin')!==u.origin)return response({error:'Same-origin request required.'},403);if(!req.headers.get('content-type')?.startsWith('application/json'))return response({error:'JSON required.'},415);}
 if(route==='/api/login'&&req.method==='POST'){const raw=await req.text();if(raw.length>1000)return response({error:'Request too large'},413);return login(req,code,JSON.parse(raw));}
 if(!validSession(req,code))return response({error:'An Academy pilot access code is required.'},401);
 if(route==='/api/session'&&req.method==='GET')return response({ok:true});
 if(route==='/api/logout'&&req.method==='POST')return response({ok:true},200,{'Set-Cookie':'mc_pilot=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'});
 const store=getStore({name:'academy-pilot-v1',consistency:'strong'});
 if(req.method==='GET'&&(route.startsWith('/books/')||route.startsWith('/campus-books/')))return asset(store,route,req.headers.get('range'));
 if(req.method==='GET'&&/^\/api\/jobs\/[0-9a-f-]{36}$/.test(route)){const id=route.split('/').at(-1);const result=await store.get('result/'+id,{type:'json'});if(result)return response(result.data,result.code);const ls=await Promise.all(['author','professor','assessment','publication'].map(x=>lock(store,x)));return ls.some(l=>l?.id===id)?response({pending:true},202):response({error:'Cloud task interrupted or expired. Open Study Rooms to check saved work.'},409);}
 if(req.method==='GET'&&allowedRead(route)){const result=await readState(store,route,options());return response(result.data,result.code);}
 if(req.method==='POST'&&allowedMutation(route)){const raw=await req.text();if(raw.length>40000)return response({error:'Request too large'},413);const body=JSON.parse(raw||'{}');if(!body||typeof body!=='object'||Array.isArray(body))return response({error:'Invalid request'},400);const id=newJobId(),lane=laneFor(route),course=route.match(/\/courses\/([0-9a-f-]{36})\//)?.[1]||null;if(!await acquire(store,id,lane,course))return response({error:lane+' Function busy. Other Functions remain available.'},409);const payload=JSON.stringify({id,route,body});try{const origin=new URL(process.env.URL||context.site?.url||u.origin).origin;const r=await fetch(origin+'/.netlify/functions/worker-background',{method:'POST',headers:{'content-type':'application/json','x-mc-worker':sign(code,'worker:'+payload)},body:payload,signal:AbortSignal.timeout(12000)});if(r.status!==202)throw Error('Worker not accepted');}catch(e){await release(store,id,lane);return response({error:'Could not start the background worker. Please check deployment logs.'},503);}return response({jobId:id},202);}
 return response({error:'Not found'},404);
 }catch(e){console.error('Pilot API error:',e?.message);return response({error:'Academy server error. Check Netlify function logs.'},500);}}
