import { reviewMeeting } from './meeting-review.mjs';
import { createLiveWorker } from './live-worker.mjs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { hashPassword, verifyPassword } from './passwords.mjs';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rm, mkdtemp, stat } from 'node:fs/promises';
import { resolve, join, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = resolve(process.env.MEMOMIND_DATA_DIR || join(root,'.local'));
const models = resolve(process.env.MEMOMIND_MODELS_DIR || local);
const port = Number(process.argv[2] || process.env.PORT || 3000);
const bindAddress = process.env.MEMOMIND_BIND_ADDRESS || '127.0.0.1';
const origin = 'http://localhost:' + port;
const configuredOrigin=process.env.MEMOMIND_HTTPS_ORIGIN;
const siteOrigin=configuredOrigin?new URL(configuredOrigin):new URL(origin);
if(configuredOrigin&&(siteOrigin.protocol!=='https:'||siteOrigin.origin!==configuredOrigin)) {
  throw new Error('MEMOMIND_HTTPS_ORIGIN must be a bare HTTPS origin.');
}
const upstreamOrigin=process.env.MEMOMIND_UPSTREAM_ORIGIN;
const upstream=upstreamOrigin&&new URL(upstreamOrigin);
if(upstream&&(!configuredOrigin||upstream.protocol!=='https:'||upstream.origin!==upstreamOrigin)) {
  throw new Error('MEMOMIND_UPSTREAM_ORIGIN requires MEMOMIND_HTTPS_ORIGIN and must be a bare HTTPS origin.');
}
const sessionLifetime=8*60*60;
const python = process.env.MEMOMIND_PYTHON || join(models, process.platform === 'win32' ? 'speech/Scripts/python.exe' : 'speech/bin/python');
const speechModel = process.env.MEMOMIND_WHISPER_MODEL || 'base';
const voiceModel = join(models,'speaker.onnx');
await mkdir(local,{recursive:true});
const keyFile = join(local,'media.key');
try {await writeFile(keyFile,randomBytes(32),{flag:'wx',mode:0o600});} catch(e) {if(e.code !== 'EEXIST') throw e;}
const dataKey = await readFile(keyFile);
const db = new DatabaseSync(join(local,'memomind.sqlite'));
let deletingMeeting=false;
db.function('meeting_deletion_allowed',()=>deletingMeeting?1:0);
db.exec(await readFile(join(root,'scripts/schema.sql'),'utf8'));
if(!db.prepare('PRAGMA table_info(audit)').all().some(column=>column.name==='reason')) db.exec('ALTER TABLE audit ADD COLUMN reason TEXT');
const captions=createLiveWorker(python,join(root,'scripts/live_speech.py'),speechModel,voiceModel);
const source = await readFile(join(root,'public/samples/review.wav'));
const hash = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const id = () => randomUUID();
const query = (sql,...args) => db.prepare(sql).all(...args);
const find = (sql,...args) => db.prepare(sql).get(...args);
const run = (sql,...args) => db.prepare(sql).run(...args);
const readable = value => JSON.parse(value);
function fail(code,message) {throw Object.assign(new Error(message),{code});}
function clean(value,max,required=true) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || (required&&!value.trim()) || value.length>max) fail(422,'Check the required fields and their lengths.');
  return value.trim();
}
function txn(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {const result=fn();db.exec('COMMIT');return result;} catch(e) {db.exec('ROLLBACK');throw e;}
}
function seal(bytes,aad) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',dataKey,iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),ciphertext]);
}
function open(bytes,aad) {
  const b=Buffer.from(bytes), cipher=createDecipheriv('aes-256-gcm',dataKey,b.subarray(0,12));
  cipher.setAAD(Buffer.from(aad));cipher.setAuthTag(b.subarray(12,28));
  return Buffer.concat([cipher.update(b.subarray(28)),cipher.final()]);
}
function audit(user,event,ref='',reason=null) {
  run('INSERT INTO audit (id,owner,event,ref,created,reason) VALUES (?,?,?,?,?,?)',id(),user,event,ref,now(),reason);
}
function meeting(user,ref) {
  const row=find('SELECT * FROM meetings WHERE owner=? AND id=?',user,ref);
  if(!row) fail(404,'Meeting not found.');
  return row;
}
function views(user) {
  const clients=query('SELECT id,name,email FROM clients WHERE owner=? ORDER BY name LIMIT 500',user);
  const meetings=query('SELECT m.id,m.title,m.channel,m.created,m.client,c.name AS clientName,m.consent,m.status,m.revision,m.digest,m.sample FROM meetings m JOIN clients c ON c.id=m.client WHERE m.owner=? ORDER BY m.created DESC LIMIT 300',user);
  const actions=query('SELECT a.id,a.meeting,a.kind,a.subject,a.status,m.title,c.name AS clientName FROM actions a JOIN meetings m ON m.id=a.meeting JOIN clients c ON c.id=m.client WHERE a.owner=? ORDER BY a.created DESC LIMIT 300',user);
  return {clients,meetings,actions,events:query('SELECT event,ref,created,reason FROM audit WHERE owner=? ORDER BY rowid DESC LIMIT 50',user)};
}
function detail(user,ref) {
  const row=meeting(user,ref);
  const {raw_audio,segments,...rest}=row;
  const original = find('SELECT segments FROM sources WHERE meeting=?',ref);
  const activity=find('SELECT spans FROM speech_activity WHERE meeting=?',ref);
  const clientName=find('SELECT client_name FROM meeting_participants WHERE meeting=?',ref)?.client_name ?? null;
  const agentReview=find('SELECT result,source_digest FROM meeting_agent_reviews WHERE meeting=?',ref);
  return {...rest, clientName, agentReview:agentReview?readable(agentReview.result):null, agentReviewStale:Boolean(agentReview&&agentReview.source_digest!==hash(segments)), draftNote:find('SELECT note FROM review_drafts WHERE meeting=?',ref)?.note ?? null, speechSpans:activity?readable(activity.spans):[], sourceSegments:original?readable(original.segments):readable(segments), hasAudio: Boolean(raw_audio||row.sample), segments:readable(segments), versions:query('SELECT version,created,digest,note FROM versions WHERE meeting=? ORDER BY version DESC',ref), actions:query('SELECT id,kind,subject,body,url,status,source FROM actions WHERE owner=? AND meeting=? ORDER BY created',user,ref)};
}
async function body(req,limit=131072) {
  const pieces=[];let total=0;
  for await(const bytes of req) {total+=bytes.length;if(total>limit) fail(413,'This request is too large.');pieces.push(bytes);}
  return Buffer.concat(pieces);
}
async function json(req,limit) {
  if(req.headers['content-type']?.split(';')[0]!=='application/json') fail(415,'Use JSON for this request.');
  let value;try{value=JSON.parse(await body(req,limit));}catch(e){if(e.code) throw e;fail(400,'Invalid JSON.');}
  if(!value||Array.isArray(value)||typeof value!=='object') fail(400,'Invalid request.');
  return value;
}
async function form(req) {
  if(!req.headers['content-type']?.startsWith('multipart/form-data;')) fail(415,'Choose an audio file.');
  try{return await new Response(await body(req,17*1024*1024),{headers:{'content-type':req.headers['content-type']}}).formData();}
  catch(e){if(e.code) throw e;fail(400,'Could not read the upload.');}
}
function validateClip(file) {
  if(!(file instanceof Blob)||file.size<500||file.size>16*1024*1024||!/^(audio\/(webm|wav|x-wav|mpeg|mp4|x-m4a|ogg|aac|flac)|video\/webm)(;|$)/.test(file.type)) fail(422,'Use a supported audio recording under 16 MiB.');
  return file;
}
function segmentList(rows,fromEngine=false,allowDraft=false) {
  if(!Array.isArray(rows)||(!allowDraft&&!rows.length)||rows.length>1200) fail(422,'Provide between 1 and 1,200 transcript segments.');
  return rows.map((row,i)=>{
    if(!row||!['adviser','client','unconfirmed'].includes(row.role)) fail(422,'Review speaker labels.');
    const start=Number.isInteger(row.start)&&row.start>=0?row.start:null;
    const end=Number.isInteger(row.end)&&row.end>start?row.end:null;
    const text=fromEngine&&row.needsText===true?'':clean(row.text,4000,!allowDraft);
    return {id:i+1,role:row.role,text,start,end,review:Boolean(text)&&row.review===true,...(!text?{needsText:true}:{})};
  });
}
function validVideo(value) {
  try {
    const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.port) return '';
    const video=url.hostname==='youtu.be'?url.pathname.slice(1):['youtube.com','www.youtube.com','m.youtube.com'].includes(url.hostname)&&url.pathname==='/watch'?url.searchParams.get('v'):'';
    return /^[\w-]{11}$/.test(video||'')?'https://www.youtube.com/watch?v='+video:'';
  } catch {return '';}
}
function generateActions(user,ref,segments,note) {
  const videos=query('SELECT title,url FROM resources WHERE owner=?',user);
  for(const segment of segments.filter(s=>s.role==='adviser'&&s.review)) {
    const quote=segment.text;
    if(!/\b(?:i(?:['’]ll| will)|we(?:['’]ll| will))\b.{0,85}\b(send|email|share|forward)\b/i.test(quote)||/\b(?:won't|will not|never|maybe|might)\b/i.test(quote)) continue;
    const isVideo=/youtube|\bvideo\b/i.test(quote);
    const exact=isVideo&&quote.match(/https:\/\/[^\s<>"']+/g)?.map(validVideo).find(Boolean);
    const candidate=isVideo&&videos.find(v=>quote.toLowerCase().includes(v.title.toLowerCase()));
    const link=exact||candidate?.url||'';
    const subject=isVideo?'Video from our meeting':'Notes from our meeting';
    const message=isVideo?('Hello,\n\nFollowing up on our conversation, here is the video we discussed:\n'+link+'\n\nBest regards'):'Hello,\n\nHere are the notes I approved from our meeting:\n\n'+note+'\n\nBest regards';
    run('INSERT INTO actions VALUES (?,?,?,?,?,?,?,?,?,?)',id(),user,ref,isVideo?'video':'email',subject,message,link,'draft',quote,now());
  }
}
async function speechReady() {return Boolean(await stat(python).catch(()=>null) && await stat(join(models,'asr.ready')).catch(()=>null));}
let speechActive=false;
async function speech(operation,clips,profile=null,languages=[],model=speechModel,{timings,timeout=240000}={}) {
  if(speechActive) fail(409,'Another recording is processing. Try again shortly.');
  if(operation==='enroll' && !await stat(voiceModel).catch(()=>null)) fail(503,'The local speaker model is still being set up.');
  if(operation==='transcribe' && !await speechReady()) fail(503,'The local speech engine is still being set up. You can import a transcript now.');
  speechActive=true;
  let directory;
  try {
    directory=await mkdtemp(join(tmpdir(),'memomind-audio-'));
    const files=[];
    for (const clip of clips) {
      const file=join(directory,'input'+files.length);
      await writeFile(file,clip);files.push(file);
    }
    const args=[join(root,'scripts/speech.py'),operation,voiceModel,model,...files];
    if(profile) await writeFile(join(directory,'profile.json'),profile);
    if(languages.length) await writeFile(join(directory,'languages.json'),JSON.stringify(languages));
    if(timings) await writeFile(join(directory,'timings.json'),JSON.stringify(timings));
    const result=await new Promise((resolve,reject)=>{
      const child=spawn(python,args,{cwd:directory,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,HF_HUB_OFFLINE:'1',OMP_NUM_THREADS:'4'}});
      let stdout='',stderr='';
      const timer=setTimeout(()=>child.kill(),timeout);
      child.stdout.on('data',data=>{stdout+=data;if(stdout.length>2e6) child.kill();});
      child.stderr.on('data',data=>{stderr=(stderr+data).slice(-300);});
      child.on('error',e=>{clearTimeout(timer);reject(e);});
      child.on('close',code=>{clearTimeout(timer);if(code===0) resolve(stdout);else reject(new Error(stderr));});
    });
    return JSON.parse(result);
  } catch(e) {
    console.error('Local speech process failed:',String(e.message).replaceAll(directory||'\0','[temporary]'));
    fail(422,'Could not process this clip. Use clear speech and a supported audio format.');
  } finally {speechActive=false;if(directory) await rm(directory,{force:true,recursive:true});}
}
const languageHints={
  auto:[],en:['en'],hi:['hi'],gu:['gu'],mr:['mr'],ta:['ta'],
  hinglish:['hi','en'],gujenglish:['gu','en'],marenglish:['mr','en'],tamenglish:['ta','en']
};
function languagesFor(value) {
  const key=value||'auto';
  if(typeof key!=='string'||!Object.hasOwn(languageHints,key)) fail(422,'Choose a supported language setting.');
  return languageHints[key];
}
async function processAudio(user,bytes,languages,model) {
  const voice=find('SELECT voice FROM users WHERE id=?',user).voice;
  const result=await speech('transcribe',[bytes],voice?open(voice,user):null,languages,model);
  return {segments:result.segments.length?segmentList(result.segments,true):[],spans:result.spans||[]};
}
async function recognizeSpeakers(user,bytes,segments,timeout) {
  const saved=find('SELECT voice FROM users WHERE id=?',user)?.voice;
  if(!saved) fail(422,'Set up your adviser voice profile in Settings before rechecking speakers.');
  const timings=segments.map(row=>[row.start,row.end]);
  const {roles}=await speech('recognize',[bytes],open(saved,user),[],speechModel,{timings,timeout});
  if(!Array.isArray(roles)||roles.length!==segments.length) fail(422,'Could not finish speaker recognition.');
  return roles;
}
async function chooseModel(quality) {
  if(!quality||quality==='standard') return speechModel;
  if(quality==='detail'&&await stat(join(models,'asr-small.ready')).catch(()=>null)) return 'small';
  fail(422,'Choose an installed speech model.');
}
const liveSessions=new Map(), deleteRequests=new Map();
const liveLimit=21*60*16000+16000;
function expire(map) {
  for(const [key,value] of map) if(value.until<Date.now()) map.delete(key);
}
function shiftSpans(spans,offset) {
  return spans.map(([start,end])=>[start+offset,end+offset]);
}
function saveSpans(ref,spans) {
  run('INSERT INTO speech_activity VALUES (?,?) ON CONFLICT(meeting) DO UPDATE SET spans=excluded.spans',ref,JSON.stringify(spans));
}
function limitAuth(bucket,limit) {
  const time=Date.now();
  const key=hash(bucket);
  run('DELETE FROM auth_attempts WHERE expires<=?',time);
  const row=db.prepare('INSERT INTO auth_attempts VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET total=total+1 RETURNING total,expires').get(key,time+60_000);
  if(row.total>limit) fail(429,'Wait a minute before trying again.');
}
function passwordInput(value) {
  if(typeof value!=='string'||value.length<12||value.length>128) fail(422,'Use a password with 12 to 128 characters.');
  return value;
}
function cookie(req){return /(?:^|;\s*)mm_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||'';}
function session(req){return find('SELECT u.id,u.email,u.name, u.voice IS NOT NULL AS enrolled FROM sessions s JOIN users u ON u.id=s.owner WHERE s.token=? AND s.expires>?',hash(cookie(req)),Date.now());}
function sessionCookie(res,token,maxAge) {
  res.setHeader('set-cookie','mm_session='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+maxAge+(configuredOrigin?'; Secure':''));
}
function startSession(req,res,owner) {
  const token=randomBytes(32).toString('hex');
  txn(()=>{
    run('DELETE FROM sessions WHERE token=? OR expires<=?',hash(cookie(req)),Date.now());
    run('INSERT INTO sessions VALUES (?,?,?)',hash(token),owner,Date.now()+sessionLifetime*1000);
  });
  sessionCookie(res,token,sessionLifetime);
}
function sample(user) {
  const client=id(),ref=id(),date=now();
  const rows=[
    {id:1,role:'client',text:'I would like to retire by sixty and keep a year of expenses aside.',start:0,end:4444,review:true},
    {id:2,role:'adviser',text:'I will prepare a comparison of the two retirement timelines.',start:4744,end:8837,review:true},
    {id:3,role:'client',text:'Please send me the comparison before our next meeting.',start:9137,end:12656,review:true},
    {id:4,role:'adviser',text:'We can review both scenarios together next month.',start:12956,end:16545,review:true}
  ];
  run('INSERT INTO clients VALUES (?,?,?,?)',client,user,'Kavya Shah','');
  run('INSERT INTO meetings VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',ref,user,client,'Retirement horizon review','In person',date,date,'review',1,JSON.stringify(rows),hash(source),null,1);
  run('INSERT INTO sources VALUES (?,?,?)',ref,user,JSON.stringify(rows));
  audit(user,'Sample meeting added',ref);
}
function send(res,status,data) {res.statusCode=status;res.setHeader('content-type','application/json; charset=utf-8');res.end(JSON.stringify(data));}
function media(res,req,bytes,type) {
  res.setHeader('content-type',type);res.setHeader('accept-ranges','bytes');
  const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
  if(range) {
    const start=Number(range[1]),end=Math.min(Number(range[2]||bytes.length-1),bytes.length-1);
    if(start>end){res.writeHead(416,{'content-range':'bytes */'+bytes.length}).end();return;}
    res.statusCode=206;res.setHeader('content-range','bytes '+start+'-'+end+'/'+bytes.length);bytes=bytes.subarray(start,end+1);
  }
  res.setHeader('content-length',bytes.length);res.end(req.method==='HEAD'?undefined:bytes);
}

async function api(req,res,url) {
  const p=url.pathname,m=req.method;
  if(m!=='GET'&&m!=='HEAD'&&req.headers.origin!==siteOrigin.origin) fail(403,'Open MemoMind from its configured address.');
  if(p==='/api/v1/health'&&m==='GET') return send(res,200,{status:'ok',database:'local',speech:await speechReady()?'ready':'setup',speechModel,detailed: Boolean(await stat(join(models,'asr-small.ready')).catch(()=>null)),voice: Boolean(await stat(voiceModel).catch(()=>null))});
  if(p==='/api/v1/session'&&m==='GET') return send(res,200,{user:session(req)||null});
  if((p==='/api/v1/signup'||p==='/api/v1/login')&&m==='POST') {
    limitAuth('auth:all',30);
    const data=await json(req);
    const email=clean(data.email,254).toLowerCase();
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(422,'Enter a valid email.');
    const password=passwordInput(data.password);
    limitAuth('auth:email:'+email,8);
    const signup=p.endsWith('signup');
    let user=find('SELECT * FROM users WHERE email=?',email);
    if(signup) {
      if(user) fail(409,'This email already has an account.');
      const name=clean(data.name,100),{salt,passwordHash}=await hashPassword(password);
      user={id:id(),name,email};
      try{txn(()=>{
        run('INSERT INTO users (id,email,name,salt,password) VALUES (?,?,?,?,?)',user.id,email,name,salt,passwordHash);
        if(!configuredOrigin) sample(user.id);
      });}
      catch(e){if(find('SELECT id FROM users WHERE email=?',email)) fail(409,'This email already has an account.');throw e;}
    } else {
      if(!await verifyPassword(password,user)) fail(401,'Email or password is incorrect.');
      if(!user.salt.startsWith('v2:')){
        const {salt,passwordHash}=await hashPassword(password);
        if(!run('UPDATE users SET salt=?,password=? WHERE id=? AND password=?',salt,passwordHash,user.id,user.password).changes) {
          fail(409,'Credentials changed. Sign in again.');
        }
      } else if(!find('SELECT id FROM users WHERE id=? AND password=?',user.id,user.password)) {
        fail(409,'Credentials changed. Sign in again.');
      }
    }
    startSession(req,res,user.id);
    return send(res,signup?201:200,{user:{id:user.id,name:user.name,email:user.email,enrolled:Boolean(user.voice)}});
  }
  const account=session(req);
  if(!account) fail(401,'Sign in to access your workspace.');
  const user=account.id;
  if(p==='/api/v1/logout'&&m==='POST'){
    run('DELETE FROM sessions WHERE token=?',hash(cookie(req)));sessionCookie(res,'',0);
    return send(res,200,{ok:true});
  }
  if(p==='/api/v1/password'&&m==='POST'){
    limitAuth('password:'+user,5);
    const data=await json(req);
    const current=passwordInput(data.currentPassword),next=passwordInput(data.newPassword);
    const credentials=find('SELECT salt,password FROM users WHERE id=?',user);
    if(!await verifyPassword(current,credentials)) fail(401,'Current password is incorrect.');
    if(next===current) fail(422,'Choose a different password.');
    const {salt,passwordHash}=await hashPassword(next);
    txn(()=>{
      if(!session(req)||!run('UPDATE users SET salt=?,password=? WHERE id=? AND password=?',salt,passwordHash,user,credentials.password).changes) {
        fail(409,'Credentials changed. Sign in again.');
      }
      run('DELETE FROM sessions WHERE owner=?',user);
      audit(user,'Password changed');
    });
    sessionCookie(res,'',0);
    return send(res,200,{ok:true});
  }
  if(p==='/api/v1/workspace'&&m==='GET') return send(res,200,views(user));
  if(p==='/api/v1/clients'&&m==='POST'){
    const d=await json(req),ref=id(),name=clean(d.name,100),email=clean(d.email,254,false);
    if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(422,'Enter a valid email.');
    run('INSERT INTO clients VALUES (?,?,?,?)',ref,user,name,email);audit(user,'Household created',ref);
    return send(res,201,{id:ref});
  }
  if(p==='/api/v1/voice'&&m==='POST'){
    const data=await form(req),files=data.getAll('sample');
    if(data.get('consent')!=='true'||files.length!==4) fail(422,'Confirm voice processing and provide four separate voice samples.');
    const clips=[];
    for(const file of files){if(file.size>2*1024*1024) fail(422,'Keep each voice sample under 2 MiB.');clips.push(Buffer.from(await validateClip(file).arrayBuffer()));}
    if(new Set(clips.map(hash)).size!==4) fail(422,'Record each prompt as a separate sample.');
    const result=await speech('enroll',clips);
    txn(()=>{run('UPDATE users SET voice=? WHERE id=?',seal(Buffer.from(JSON.stringify(result)),user),user);audit(user,'Voice profile enrolled');});
    return send(res,200,{enrolled:true});
  }
  if(p==='/api/v1/voice'&&m==='DELETE'){txn(()=>{run('UPDATE users SET voice=NULL WHERE id=?',user);audit(user,'Voice profile deleted');});return send(res,200,{ok:true});}
  if(p==='/api/v1/resources'&&m==='POST'){
    const d=await json(req),title=clean(d.title,160),link=validVideo(d.url);
    if(!link) fail(422,'Enter a direct HTTPS YouTube video link.');
    run('INSERT INTO resources VALUES (?,?,?,?)',id(),user,title,link);
    return send(res,201,{title,url:link});
  }
  if(p==='/api/v1/consent'&&m==='POST'){
    const d=await json(req),client=find('SELECT id FROM clients WHERE id=? AND owner=?',clean(d.client,80),user);
    if(!client) fail(404,'Household not found.');
    if(d.granted!==true) fail(422,'Confirm participant permission first.');
    const ref=id(),recorded=now();
    txn(()=>{run('INSERT INTO consents VALUES (?,?,?,?,0)',ref,user,client.id,recorded);audit(user,'Capture consent attested',ref);});
    return send(res,201,{id:ref,recorded});
  }
  if(p==='/api/v1/live-caption'&&m==='POST'){
    if(req.headers['content-type']!=='application/octet-stream') fail(415,'Expected microphone audio.');
    if(!await speechReady()) fail(503,'The speech model is unavailable.');
    const receipt=clean(url.searchParams.get('receipt'),80);
    const permission=find('SELECT id FROM consents WHERE owner=? AND id=? AND used=0 AND recorded>=?',user,receipt,new Date(Date.now()-30*60000).toISOString());
    if(!permission) fail(404,'Active recording consent not found.');
    const start=Number(url.searchParams.get('start'));
    const languageKey=url.searchParams.get('languages');
    const languages=languagesFor(languageKey);
    if(!Number.isSafeInteger(start)||start<0||start>=liveLimit) fail(422,'Invalid recording length.');
    const bytes=await body(req,24*16000);
    if(!bytes.length||bytes.length%2||start+bytes.length/2>liveLimit) fail(422,'Invalid microphone audio.');
    expire(liveSessions);
    let live=liveSessions.get(receipt);
    if(!live){
      if(start!==0||liveSessions.size>=32) fail(409,'Start a new live recording.');
      live={owner:user,languageKey,samples:0,segments:[],spans:[],until:Date.now()+30*60000};
      liveSessions.set(receipt,live);
    }
    if(live.owner!==user||live.languageKey!==languageKey||live.samples!==start||live.busy) fail(409,'Microphone audio arrived out of order.');
    const voice=find('SELECT voice FROM users WHERE id=?',user).voice;
    live.busy=true;
    try{
      let captionsResult;
      try {captionsResult=await captions.decode(bytes,languages,voice?readable(open(voice,user)):null);}
      catch {fail(503,'Live captions paused. The full recording can still be processed.');}
      const offset=Math.round(start*1000/16000);
      const segments=captionsResult.segments.map(row=>({...row,start:row.start+offset,end:row.end+offset,review:false}));
      if(live.segments.length+segments.length>1200) fail(422,'This recording has too many transcript segments.');
      live.segments.push(...segments);
      live.spans.push(...shiftSpans(captionsResult.spans,offset));
      live.samples+=bytes.length/2;
      return send(res,200,{segments});
    }finally{live.busy=false;}
  }
  if(p==='/api/v1/meetings'&&m==='POST'){
    const upload=req.headers['content-type']?.startsWith('multipart/form-data;');
    const d=upload?Object.fromEntries(await form(req)):await json(req),ref=id();
    const client=find('SELECT id FROM clients WHERE id=? AND owner=?',clean(d.client,80),user);
    if(!client) fail(404,'Household not found.');
    if(![true,'true'].includes(d.consent)) fail(422,'Confirm participant consent first.');
    const title=clean(d.title,160),channel=clean(d.channel,30),date=now();
    const clientName=clean(d.clientName,100,false);
    if(!['In person','Online','Phone','Import','Manual'].includes(channel)) fail(422,'Choose a meeting channel.');
    let raw=null,segments,digest,receipt=null,spans=[];
    if(upload){
      receipt=find("SELECT id,recorded FROM consents WHERE owner=? AND client=? AND id=? AND used=0 AND recorded>=?",user,client.id,clean(d.receipt,80),new Date(Date.now()-30*60000).toISOString());
      if(!receipt) fail(422,'Confirm capture consent again before uploading.');
      const clip=validateClip(d.audio);const bytes=Buffer.from(await clip.arrayBuffer());
      const languages=languagesFor(d.languages), model=await chooseModel(d.quality);
      raw=seal(Buffer.concat([Buffer.from(clip.type+'\n'),bytes]),ref);
      digest=hash(bytes);
      const live=liveSessions.get(receipt.id);
      const completed=Number(d.liveSamples);
      try {
        if (model===speechModel&&live?.owner===user&&!live.busy&&live.languageKey===d.languages&&completed>0&&live.samples===completed) {
          segments=live.segments.length?segmentList(live.segments,true):[];
          spans=live.spans;
          if(segments.length&&completed<=90*16000&&account.enrolled){
            try{
              const roles=await recognizeSpeakers(user,bytes,segments,12000);
              if(roles.some(role=>role!=='unconfirmed')){
                segments=segments.map((row,i)=>({...row,role:roles[i]}));
              }
            }catch(e){
              if(![409,422,503].includes(e.code)) throw e;
            }
          }
        } else ({segments,spans}=await processAudio(user,bytes,languages,model));
      }
      catch(e) {
        if(![409,422,503].includes(e.code)) throw e;
        segments=[];
      }
    }else{
      segments=segmentList(d.segments);digest=hash(JSON.stringify(segments));
    }
    txn(()=>{
      if(receipt && !run('UPDATE consents SET used=1 WHERE owner=? AND id=? AND used=0',user,receipt.id).changes) fail(409,'This consent receipt was already used.');
      run('INSERT INTO meetings VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',ref,user,client.id,title,channel,date,receipt?.recorded||date,'review',1,JSON.stringify(segments),digest,raw,0);
      if(clientName) run('INSERT INTO meeting_participants VALUES (?,?)',ref,clientName);
      run('INSERT INTO sources VALUES (?,?,?)',ref,user,JSON.stringify(segments));
      saveSpans(ref,spans);
      audit(user,'Consent recorded',ref);audit(user,'Evidence captured',ref);
    });
    if(receipt) liveSessions.delete(receipt.id);
    return send(res,201,{id:ref});
  }
  const match=/^\/api\/v1\/meetings\/([a-f0-9-]{36})(?:\/(audio|review|reprocess|recognize-speakers|agentic-review|export|delete-intent))?$/.exec(p);
  if(match){
    const [,ref,action]=match,row=meeting(user,ref);
    if(!action&&m==='GET') return send(res,200,detail(user,ref));
    if(action==='delete-intent'&&m==='POST'){
      const data=await json(req);
      if(data.confirm!==true||data.revision!==row.revision) fail(409,'Reload the meeting and confirm deletion.');
      expire(deleteRequests);
      if(deleteRequests.size>=500) fail(429,'Too many deletion requests. Try again in a minute.');
      const token=id();
      deleteRequests.set(token,{user,ref,revision:row.revision,until:Date.now()+2*60000});
      return send(res,201,{token});
    }
    if(!action&&m==='DELETE'){
      const data=await json(req);
      expire(deleteRequests);
      const pending=deleteRequests.get(data.token);
      if(!pending||pending.user!==user||pending.ref!==ref||pending.revision!==row.revision) fail(422,'Confirm deletion in both steps before continuing.');
      if(typeof data.reason!=='string'||!data.reason.trim()) fail(422,'Enter a reason for deleting this meeting.');
      const reason=clean(data.reason,500);
      deleteRequests.delete(data.token);
      txn(()=>{
        deletingMeeting=true;
        try{
          run('DELETE FROM speech_activity WHERE meeting=?',ref);
          run('DELETE FROM actions WHERE meeting=? AND owner=?',ref,user);
          run('DELETE FROM versions WHERE meeting=? AND owner=?',ref,user);
          run('DELETE FROM sources WHERE meeting=? AND owner=?',ref,user);
          run('DELETE FROM meetings WHERE id=? AND owner=?',ref,user);
          audit(user,'Meeting deleted',ref,reason);
        }finally{deletingMeeting=false;}
      });
      return send(res,200,{deleted:true});
    }
    if(action==='audio'&&['GET','HEAD'].includes(m)){
      if(row.sample) return media(res,req,source,'audio/wav');
      if(!row.raw_audio) fail(404,'This record has no audio.');
      const bytes=open(row.raw_audio,ref),position=bytes.indexOf(10);
      return media(res,req,bytes.subarray(position+1),bytes.subarray(0,position).toString());
    }
    if(action==='recognize-speakers'&&m==='POST'){
      if(row.status==='approved') fail(409,'Only draft recordings can have their speaker suggestions refreshed.');
      const data=await json(req);
      if(data.revision!==row.revision) fail(409,'This meeting changed. Reload before rechecking speakers.');
      const stored=readable(row.segments);
      if(!row.raw_audio||!stored.some(turn=>turn.start!==null&&turn.end!==null)) fail(422,'A timestamped audio recording is needed.');
      const raw=open(row.raw_audio,ref);
      const roles=await recognizeSpeakers(user,raw.subarray(raw.indexOf(10)+1),stored);
      const segments=stored.map((turn,i)=>turn.role==='unconfirmed'&&!turn.review&&roles[i]!=='unconfirmed'?{...turn,role:roles[i]}:turn);
      const changed=segments.filter((turn,i)=>turn.role!==stored[i].role).length;
      if(changed) txn(()=>{
        if(!run("UPDATE meetings SET segments=?,revision=revision+1 WHERE id=? AND owner=? AND revision=? AND status='review'",JSON.stringify(segments),ref,user,row.revision).changes) fail(409,'This meeting changed. Reload before rechecking speakers.');
        audit(user,'Speaker suggestions refreshed',ref);
      });
      else if(meeting(user,ref).revision!==row.revision) fail(409,'This meeting changed. Reload before rechecking speakers.');
      return send(res,200,{meeting:detail(user,ref),changed});
    }
    if(action==='reprocess'&&m==='POST'){
      if(row.status==='approved') fail(409,'Only draft recordings can be reprocessed.');
      if(!row.raw_audio) fail(422,'This draft has no original recording to process.');
      const data=await json(req);
      if(data.revision!==row.revision) fail(409,'This meeting changed. Reload before processing.');
      const raw=open(row.raw_audio,ref);
      const {segments,spans}=await processAudio(user,raw.subarray(raw.indexOf(10)+1),languagesFor(data.languages),await chooseModel(data.quality));
      txn(()=>{
        if(!run("UPDATE meetings SET segments=?,revision=revision+1 WHERE id=? AND owner=? AND revision=? AND status='review'",JSON.stringify(segments),ref,user,row.revision).changes) fail(409,'This meeting changed. Reload before processing.');
        saveSpans(ref,spans);
        audit(user,'Recording transcribed again',ref);
      });
      return send(res,200,detail(user,ref));
    }
    if(action==='agentic-review'&&m==='POST'){
      const data=await json(req);
      const digest=hash(row.segments);
      if(data.revision!==row.revision) fail(409,'This meeting changed. Reopen it before generating a review.');
      const segments=readable(row.segments);
      if(!segments.some(turn=>turn.text.trim())) fail(422,'Add a transcript before generating a review.');
      const cached=find('SELECT result FROM meeting_agent_reviews WHERE meeting=? AND source_digest=?',ref,digest);
      const prior=cached?readable(cached.result):null;
      if(prior?.format===3&&prior.engine==='local-model') return send(res,200,{review:prior});
      const review=await reviewMeeting(segments,join(models,'review'));
      txn(()=>{
        if(hash(meeting(user,ref).segments)!==digest) fail(409,'The transcript changed while the review was generating. Try again.');
        run('INSERT INTO meeting_agent_reviews VALUES (?,?,?) ON CONFLICT(meeting) DO UPDATE SET source_digest=excluded.source_digest,result=excluded.result',ref,digest,JSON.stringify(review));
      });
      return send(res,200,{review});
    }
    if(action==='review'&&m==='POST'){
      const d=await json(req,2*1024*1024),segments=segmentList(d.segments,false,d.approve!==true),note=clean(d.note,15000,false);
      const original=readable(row.segments);
      if(segments.length!==original.length) fail(422,'Each source segment needs a corresponding reviewed segment.');
      segments.forEach((segment,i)=>{segment.start=original[i].start;segment.end=original[i].end;});
      if(d.approve===true&&(!note||segments.some(s=>!s.review))) fail(422,'Review every speaker label and write the approved note.');
      txn(()=>{
        const current=meeting(user,ref);
        if(d.revision!==current.revision) fail(409,'This meeting changed. Reload before saving.');
        const revision=current.revision+1;
        run('UPDATE meetings SET segments=?,revision=?,status=? WHERE id=? AND owner=?',JSON.stringify(segments),revision,d.approve?'approved':'review',ref,user);
        if(d.approve===true){
          run('DELETE FROM review_drafts WHERE meeting=?',ref);
          const prior=find('SELECT digest FROM versions WHERE meeting=? ORDER BY version DESC LIMIT 1',ref)?.digest||current.digest;
          const digest=hash(JSON.stringify({prior,note,segments,revision,owner:user}));
          run('INSERT INTO versions VALUES (?,?,?,?,?,?,?)',ref,revision,user,now(),digest,note,JSON.stringify(segments));
          run("UPDATE actions SET status='superseded' WHERE meeting=? AND status='draft'",ref);
          generateActions(user,ref,segments,note);
          audit(user,'Record approved',ref);
        } else {
          run('INSERT INTO review_drafts (meeting,note) VALUES (?,?) ON CONFLICT(meeting) DO UPDATE SET note=excluded.note',ref,note);
          audit(user,'Review saved',ref);
        }
      });
      return send(res,200,detail(user,ref));
    }
    if(action==='export'&&m==='GET'){
      const versions=query('SELECT version,created,digest,note,segments FROM versions WHERE meeting=? ORDER BY version',ref).map(v=>({...v,segments:readable(v.segments)}));
      if(!versions.length) fail(409,'Approve a record before exporting it.');
      const value=detail(user,ref);delete value.segments;delete value.actions;delete value.draftNote;delete value.agentReview;delete value.agentReviewStale;
      res.setHeader('content-disposition','attachment; filename="memomind-evidence.json"');
      audit(user,'Evidence exported',ref);
      return send(res,200,{...value,versions});
    }
  }
  const draft=/^\/api\/v1\/actions\/([a-f0-9-]{36})\/approve$/.exec(p);
  if(draft&&m==='POST') {
    const d=await json(req),action=find('SELECT a.*,c.email FROM actions a JOIN meetings m ON m.id=a.meeting JOIN clients c ON c.id=m.client WHERE a.owner=? AND a.id=?',user,draft[1]);
    if(!action||action.status!=='draft') fail(404,'Active draft not found.');
    if(d.approve!==true) fail(422,'Confirm the follow-up before preparing email.');
    const recipient=clean(d.recipient||action.email,254),subject=clean(d.subject,160),message=clean(d.body,5000);
    if(!/^[\w.+%-]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(recipient)||/[\r\n]/.test(subject)) fail(422,'Check the recipient and subject.');
    const link=action.kind==='video'?validVideo(d.url||action.url):'';
    if(action.kind==='video'&&!link) fail(422,'Select and verify a direct YouTube link.');
    const finalBody=link&&!message.includes(link)?message+'\n\n'+link:message;
    txn(()=>{run("UPDATE actions SET status='approved',subject=?,body=?,url=? WHERE id=? AND owner=?",subject,finalBody,link,action.id,user);audit(user,'Follow-up approved for email handoff',action.meeting);});
    return send(res,200,{mailto:'mailto:'+recipient+'?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(finalBody)});
  }
  fail(404,'That route was not found.');
}

const assets=new Map([['/','index.html'],['/workspace','index.html'],['/signup','index.html'],['/login','index.html'],['/app.js','app.js'],['/microphone.js','microphone.js'],['/pcm-worklet.js','pcm-worklet.js'],['/live-captions.js','live-captions.js'],['/speech-audio.js','speech-audio.js'],['/style.css','style.css'],['/transcript-import.js','transcript-import.js']]);
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
createServer(async(req,res)=>{
  res.setHeader('cache-control','no-store');
  res.setHeader('x-content-type-options','nosniff');
  res.setHeader('x-frame-options','DENY');
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('permissions-policy','microphone=(self), camera=(), geolocation=()');
  res.setHeader('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  try {
    if(req.headers.host!==siteOrigin.host&&req.headers.host!==upstream?.host) fail(403,'Use '+siteOrigin.origin);
    const url=new URL(req.url,siteOrigin);
    if(url.origin!==siteOrigin.origin) fail(403,'Use the configured workspace address.');
    if(url.pathname.startsWith('/api/')) return await api(req,res,url);
    const file=assets.get(url.pathname);
    if(!file||!['GET','HEAD'].includes(req.method)) fail(404,'Page not found.');
    const bytes=await readFile(join(root,'public',file));
    res.setHeader('content-type',types[extname(file)]);res.end(req.method==='HEAD'?undefined:bytes);
  } catch(error) {
    const status=Number.isInteger(error.code)?error.code:500;
    if(status===500) console.error('Local request failed:',error.code||error.name);
    if(!res.headersSent) send(res,status,{error:status===500?'MemoMind could not complete this request.':error.message});
  }
}).listen(port,bindAddress,async()=>{console.log('MemoMind is ready at '+siteOrigin.origin);if(await speechReady()) captions.warm().catch(()=>{});});
