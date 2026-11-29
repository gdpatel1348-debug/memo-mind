
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { scryptSync } from 'node:crypto';

let temp,child,base;
before(async()=>{
  const probe=createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  base='http://localhost:'+port;
  temp=await mkdtemp(join(tmpdir(),'memomind-test-'));
  child=spawn(process.execPath,['scripts/preview.mjs',String(port)],{env:{...process.env,MEMOMIND_DATA_DIR:temp},stdio:['ignore','pipe','inherit'],windowsHide:true});
  await new Promise((resolve,reject)=>{
    child.once('error',reject);child.once('exit',()=>reject(new Error('Local server exited')));
    child.stdout.once('data',resolve);
  });
});
after(async()=>{
  if(child&&child.exitCode===null){child.kill();await new Promise(resolve=>child.once('close',resolve));}
  if(temp) await rm(temp,{recursive:true,force:true,maxRetries:4,retryDelay:250});
});
async function call(path,{data,cookie,origin=base,method=data?'POST':'GET'}={}){
  const result=await fetch(base+'/api/v1/'+path,{method,headers:{origin,...(data?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{})},body:data?JSON.stringify(data):undefined});
  const type=result.headers.get('content-type');
  return {status:result.status,cookie:result.headers.get('set-cookie')?.split(';')[0],data:type?.includes('json')?await result.json():await result.arrayBuffer()};
}
test('account isolation, source preservation, reviewed commitments, export and session revocation',async()=>{
  assert.equal((await call('workspace')).status,401);
  const a=await call('signup',{data:{name:'Test Adviser',email:'adviser@example.test',password:'test-password-123'}});
  const b=await call('signup',{data:{name:'Other Adviser',email:'other@example.test',password:'other-password-123'}});
  assert.equal(a.status,201);assert.equal(b.status,201);
  const cookie=a.cookie;
  assert.equal((await call('logout',{data:{},cookie,origin:'http://example.test'})).status,403);
  const ws=(await call('workspace',{cookie})).data;
  const client=ws.clients[0].id;
  assert.equal((await call('consent',{cookie:b.cookie,data:{client,granted:true}})).status,404);
  assert.equal((await call('meetings/'+ws.meetings[0].id+'/audio',{cookie:b.cookie})).status,404);
  const segments=[{role:'client',text:'I may need three lakh rupees within two years.',review:true},{role:'adviser',text:'I will share the notes by email.',review:true}];
  const created=await call('meetings',{cookie,data:{client,consent:true,title:'Test conversation',clientName:'Meera Iyer',channel:'In person',segments}});
  assert.equal(created.status,201);
  const ref='meetings/'+created.data.id;
  assert.equal((await call(ref,{cookie})).data.clientName,'Meera Iyer');
  assert.equal((await call(ref+'/agentic-review',{cookie:b.cookie,data:{revision:1}})).status,404);
  const review=await call(ref+'/agentic-review',{cookie,data:{revision:1}});
  assert.equal(review.status,200);
  assert.equal(review.data.review.format,3);
  assert.deepEqual(review.data.review.comparisons,[]);
  assert.deepEqual((await call(ref,{cookie})).data.agentReview,review.data.review);
  assert.equal((await call(ref+'/export',{cookie})).status,409);
  const revised=segments.map((s,i)=>i?s:{...s,text:'I may need ₹3 lakh within two years.'});
  const saved=await call(ref+'/review',{cookie,data:{segments:[{...revised[0],review:false}, {...revised[1],text:'',review:false}],revision:1,approve:false,note:'Saved draft note.'}});
  assert.equal(saved.status,200);
  assert.deepEqual(saved.data.agentReview,review.data.review);
  assert.equal(saved.data.agentReviewStale,true);
  assert.equal((await call(ref,{cookie})).data.draftNote,'Saved draft note.');
  assert.equal(saved.data.segments[1].needsText,true);
  const approval={segments:revised,revision:saved.data.revision,approve:true,note:'Client may need ₹3 lakh within two years.'};
  assert.equal((await call(ref+'/review',{cookie,data:{...approval,segments:revised.map(s=>({...s,review:false}))}})).status,422);
  const approved=await call(ref+'/review',{cookie,data:approval});
  assert.equal(approved.status,200);
  assert.equal(approved.data.actions.length,1);
  assert.equal(approved.data.sourceSegments[0].text,segments[0].text);
  assert.equal((await call(ref+'/review',{cookie,data:approval})).status,409);
  assert.equal((await call(ref+'/export',{cookie})).data.versions.length,1);
  const action='actions/'+approved.data.actions[0].id+'/approve';
  const draft={recipient:'client@example.test',subject:'Our notes',body:'Reviewed notes'};
  assert.equal((await call(action,{cookie,data:draft})).status,422);
  assert.match((await call(action,{cookie,data:{...draft,approve:true}})).data.mailto,/^mailto:client@example\.test\?/);
  assert.equal((await call(ref,{method:'DELETE',cookie,data:{reason:'Duplicate meeting'}})).status,422);
  const intent=await call(ref+'/delete-intent',{cookie,data:{revision:approved.data.revision,confirm:true}});
  assert.equal(intent.status,201);
  assert.equal((await call(ref,{method:'DELETE',cookie:b.cookie,data:{token:intent.data.token,reason:'Duplicate meeting'}})).status,404);
  assert.equal((await call(ref,{method:'DELETE',cookie,data:{token:intent.data.token,reason:'   '}})).status,422);
  assert.equal((await call(ref,{method:'DELETE',cookie,data:{token:intent.data.token,reason:'Duplicate meeting'}})).status,200);
  assert.equal((await call(ref,{cookie})).status,404);
  const updated=(await call('workspace',{cookie})).data;
  assert.equal(updated.actions.some(a=>a.meeting===created.data.id),false);
  assert.equal(updated.events[0].event,'Meeting deleted');
  assert.equal(updated.events[0].reason,'Duplicate meeting');
  assert.equal((await call('logout',{cookie,data:{}})).status,200);
  assert.equal((await call('workspace',{cookie})).status,401);
  assert.equal((await call('login',{data:{email:'adviser@example.test',password:'test-password-123'}})).status,200);
});

test('password changes verify the current password and revoke every local session',async()=>{
  const email='password-test@example.test',password='original-password-42',next='replacement-password-42';
  const account=await call('signup',{data:{name:'Password Test',email,password}});
  assert.equal(account.status,201);
  const other=await call('login',{data:{email,password}});
  assert.equal(other.status,200);
  const endpoint='password';
  assert.equal((await call(endpoint,{cookie:account.cookie,data:{currentPassword:'incorrect-password-42',newPassword:next}})).status,401);
  assert.equal((await call('workspace',{cookie:other.cookie})).status,200);
  assert.equal((await call(endpoint,{cookie:account.cookie,data:{currentPassword:password,newPassword:next}})).status,200);
  assert.equal((await call('workspace',{cookie:account.cookie})).status,401);
  assert.equal((await call('workspace',{cookie:other.cookie})).status,401);
  assert.equal((await call('login',{data:{email,password}})).status,401);
  assert.equal((await call('login',{data:{email,password:next}})).status,200);
});

test('existing SQLite accounts can sign in and upgrade their stored hash',async()=>{
  const db=new DatabaseSync(join(temp,'memomind.sqlite'));
  const password='legacy-test-password-42',email='legacy@example.test',salt='synthetic-legacy-salt';
  const legacy=scryptSync(password,salt,64).toString('hex');
  try{
    db.prepare('INSERT INTO users (id,email,name,salt,password) VALUES (?,?,?,?,?)').run('legacy-owner',email,'Legacy User',salt,legacy);
    assert.equal((await call('login',{data:{email,password}})).status,200);
    const stored=db.prepare('SELECT salt,password FROM users WHERE id=?').get('legacy-owner');
    assert.match(stored.salt,/^v2:/);
    assert.notEqual(stored.password,legacy);
    assert.equal((await call('login',{data:{email,password}})).status,200);
  }finally{db.close();}
});
