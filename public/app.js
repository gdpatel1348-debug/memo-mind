import { downloadSpeechAudio } from './speech-audio.js';
import { openCaptions } from './live-captions.js';
import { formatTime, listMicrophones, meetingInput, monitorMicrophone } from './microphone.js';
import { parseCaptions } from './transcript-import.js';
const app=document.querySelector('#app'),dialog=document.querySelector('#dialog'),toast=document.querySelector('#toast');
let user,workspace,health={},hosted=false,screen='Desk',selected,activeCapture,editingReview;
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=value=>new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',year:'numeric'}).format(new Date(value));
const clock=ms=>ms==null?'—':Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
const sameDay=new Intl.DateTimeFormat('en-IN',{weekday:'long',month:'long',day:'numeric'}).format(new Date());
const paths={Desk:'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z',Meetings:'M4 4h16v13H8l-4 4zM8 9h8M8 13h5',Households:'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m13-13a3 3 0 0 1 0 6m3 7v-2a4 4 0 0 0-2-3M13 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0', 'Follow-ups':'M4 5h16v14H4zM4 7l8 6 8-6',Settings:'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2', plus:'M12 5v14M5 12h14', search:'M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM15 15l5 5', lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3', audio:'M3 12h2m3-5v10m4-14v18m4-14v10m3-5h2'};
const icon=(name,size=17)=>'<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[name]+'"/></svg>';
const brand='<span class="brand"><span class="mark">'+icon('audio',22)+'</span><strong>MemoMind</strong></span>';
const badge=(label,cls='')=>'<span class="badge '+cls+'">'+escape(label)+'</span>';
function notify(text){toast.textContent=text;toast.classList.add('on');clearTimeout(notify.timer);notify.timer=setTimeout(()=>toast.classList.remove('on'),4200);}
async function api(path,data,method=data?'POST':'GET'){
  const body=data instanceof FormData?data:data?JSON.stringify(data):undefined;
  const response=await fetch('/api/v1/'+path,{method,body,headers:body&&typeof body==='string'?{'content-type':'application/json'}:{}});
  const value=await response.json();
  if(!response.ok){
    const failure=new Error(value.error||'Could not complete the request.');
    failure.code=value.code;
    const retry=Number(response.headers.get('retry-after'));
    if(Number.isSafeInteger(retry)&&retry>0) failure.message+=' Try again in about '+Math.ceil(retry/60)+' minute'+(retry>60?'s':'')+'.';
    throw failure;
  }
  return value;
}
async function waitForSpeech(id){
  for(let attempt=0;attempt<150;attempt++){
    const result=await api('speech-jobs/'+id);
    if(!result.pending) return result;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  throw new Error('Audio is still processing. Check Meetings or Settings shortly.');
}
async function uploadSpeech(kind,files,fields){
  const {id,uploads}=await api('audio-uploads',{...fields,kind,
    clips:files.map(file=>({size:file.size,type:file.type}))});
  for(const [index,file] of files.entries()){
    const response=await fetch(uploads[index],{method:'PUT',body:file,
      headers:{'content-type':'application/octet-stream'},credentials:'omit'});
    if(!response.ok) throw new Error('The private audio upload failed. Try uploading again.');
  }
  await api('audio-uploads/'+id,{});
  return {id};
}
function error(form,value){form.querySelector('.error').textContent=value.message||String(value);}
function useForm(form,handler) {
  form.addEventListener('submit',async event=>{
    event.preventDefault();const button=event.submitter||form.querySelector('[type=submit]');
    if(button) button.disabled=true;
    error(form,'');
    try{await handler(new FormData(form),form,button);}catch(e){error(form,e);}
    finally{if(button) button.disabled=false;}
  });
}
function makeDialog(title,content) {
  if(dialog.open) dialog.close();
  dialog.innerHTML='<header><h2 id="dialog-title">'+escape(title)+'</h2><button type="button" class="close" aria-label="Close dialog">×</button></header>'+content;
  dialog.querySelector('.close').onclick=()=>dialog.close();
  dialog.showModal();
  return dialog;
}
dialog.addEventListener('close',()=>{activeCapture?.stop();activeCapture=null;});
function authLayout(content){
  app.innerHTML='<div class="auth-layout"><section class="auth-art">'+brand+'<div><p class="eyebrow">THE ADVISER’S RECORD</p><h1>Good advice<br>starts with<br><em>listening.</em></h1><p>Keep the conversation, the evidence and the next step together.</p></div><span class="auth-foot">'+icon('lock')+(hosted?' Private workspace':' Private local workspace')+'</span></section><main id="main" class="auth-main">'+content+'</main></div>';
}
function confirmEmail(email){
  authLayout('<form><p class="eyebrow">MEMOMIND WORKSPACE</p><h2 tabindex="-1">Confirm your email</h2><p class="muted">If you received a confirmation email for <strong>'+escape(email)+'</strong>, open its link and then sign in. You can also check spam or request another email below.</p><p class="error" role="alert"></p><p class="muted" role="status" hidden></p><button type="button" class="button primary full" id="return-sign-in">Go to sign in</button><p class="switch"><button type="submit" class="text-button">Resend confirmation email</button></p></form>');
  const form=app.querySelector('form');
  form.querySelector('h2').focus();
  form.querySelector('#return-sign-in').onclick=()=>auth(false,email);
  useForm(form,async()=>{
    const status=form.querySelector('[role="status"]');
    status.hidden=true;
    await api('auth/resend-confirmation',{email});
    status.textContent='If this address is awaiting confirmation, a new email has been requested.';
    status.hidden=false;
  });
}
function auth(signup=false,email=''){
  history.replaceState({},'',signup?'/signup':'/login');
  const intro=signup?(hosted?'Create a private workspace for your meetings.':'Start with a synthetic meeting you can review.'):'Sign in to continue to your adviser desk.';
  authLayout('<form><p class="eyebrow">MEMOMIND WORKSPACE</p><h2>'+(signup?'Create your account':'Welcome back')+'</h2><p class="muted">'+intro+'</p>'+(signup?'<label>Full name<input name="name" autocomplete="name" required maxlength="100"></label>':'')+'<label>Email address<input type="email" name="email" autocomplete="username" placeholder="you@example.com" required></label><label>Password<input name="password" type="password" autocomplete="'+(signup?'new-password':'current-password')+'" required minlength="12" maxlength="128" placeholder="At least 12 characters"></label><p class="error" role="alert"></p><button class="button primary full" type="submit">'+(signup?'Create account':'Sign in')+'</button><p class="switch">'+(signup?'Already have an account?':'First time here?')+' <a href="'+(signup?'/login':'/signup')+'" id="auth-switch">'+(signup?'Sign in':'Create an account')+'</a></p>'+(hosted?'<p class="switch"><button type="button" class="text-button" id="confirmation-help">Resend confirmation email</button></p>':'')+'</form>');
  const form=app.querySelector('form');
  const address=form.elements.email;
  address.value=email;
  form.querySelector('#auth-switch').onclick=e=>{e.preventDefault();auth(!signup,address.value);};
  const help=form.querySelector('#confirmation-help');
  if(help) help.onclick=()=>{if(address.reportValidity()) confirmEmail(address.value);};
  useForm(form,async data=>{
    const fields=Object.fromEntries(data);
    let result;
    try{result=await api(signup?'signup':'login',fields);}
    catch(failure){
      if(hosted&&failure.code==='email_not_confirmed'){
        confirmEmail(fields.email);
        return;
      }
      throw failure;
    }
    if(result.confirmationRequired){confirmEmail(fields.email);return;}
    user=result.user;
    await refresh();
    history.replaceState({},'','/workspace');
    screen=signup?'Settings':'Desk';
    render();
    if(signup) notify('Account created. Your workspace is ready.');
  });
}
async function refresh(){workspace=await api('workspace');health=await api('health');}
function nav(name){return '<button class="nav '+(screen===name?'active':'')+'" data-screen="'+name+'" '+(screen===name?'aria-current="page"':'')+'>'+icon(name)+name+'</button>';}
function rows(meetings){
  return meetings.length?'<div class="table-wrap"><table><thead><tr><th>Meeting</th><th>Household</th><th>Date</th><th>Status</th></tr></thead><tbody>'+meetings.map(m=>'<tr><td><button class="row-title" data-meeting="'+m.id+'">'+escape(m.title)+'</button><span class="row-sub">'+escape(m.channel)+(m.sample?' · Synthetic sample':'')+'</span></td><td>'+escape(m.clientName)+'</td><td>'+date(m.created)+'</td><td>'+badge(m.status==='approved'?'Approved':'Needs review',m.status==='approved'?'green':'sand')+'</td></tr>').join('')+'</tbody></table></div>':'<div class="empty">No meetings here yet.</div>';
}
function desk(){
  const pending=workspace.meetings.filter(m=>m.status==='review');
  const focus=pending[0];
  return '<div class="welcome"><div><p class="eyebrow">'+escape(sameDay.toUpperCase())+'</p><h1>Good to see you, <em>'+escape(user.name.split(' ')[0])+'.</em></h1><p class="muted">Review conversations and keep the next step in view.</p></div></div><div class="desk-grid"><article class="feature"><div><p class="eyebrow">UP NEXT</p><h2>'+escape(focus?.title||'You’re up to date')+'</h2><p>'+escape(focus?focus.clientName+' · '+focus.channel:'Capture your next client conversation.')+'</p><button class="button paper" '+(focus?'data-meeting="'+focus.id+'"':'data-new')+'>'+(focus?'Review meeting':'New meeting')+'</button></div><span class="signal" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span></article><div class="metrics"><div><span>Ready to review</span><strong>'+pending.length+'</strong></div><div><span>Client households</span><strong>'+workspace.clients.length+'</strong></div><div><span>Follow-up drafts</span><strong>'+workspace.actions.filter(a=>a.status==='draft').length+'</strong></div></div></div><section class="panel"><header class="section-head"><h2>Recent meetings</h2><button class="text-button" data-screen="Meetings">All meetings</button></header>'+rows(workspace.meetings.slice(0,5))+'</section>';
}
function pageHead(title,copy=''){return '<div class="page-head"><h1>'+title+'</h1>'+(copy?'<p class="muted">'+copy+'</p>':'')+'</div>';}
function recordingStatus(){
  const uploads=workspace.uploads||[];
  return uploads.length?'<section class="panel pad"><h2>Recording uploads</h2>'+uploads.map(job=>
    '<p><strong>'+escape(job.title)+'</strong> · '+escape(job.status==='failed'?
      job.error||'Processing failed. Upload the recording again.':job.status==='queued'?'Waiting for speech worker':'Transcribing recording')+'</p>').join('')+'</section>':'';
}
function watchRecordingUploads(){
  const status=app.querySelector('#recording-status');
  if(!status||!workspace.uploads?.some(job=>job.status!=='failed')) return;
  setTimeout(async()=>{
    if(!status.isConnected) return;
    try{
      const next=await api('workspace');
      if(!status.isConnected) return;
      workspace=next;
      const markup=recordingStatus();
      if(status.innerHTML!==markup) status.innerHTML=markup;
      const filter=app.querySelector('#filter');
      if(filter) filter.dispatchEvent(new Event('input'));
    }catch{
      if(!status.isConnected) return;
    }
    watchRecordingUploads();
  },4000);
}
function meetingsView(){return pageHead('Meetings','Open a recording or a transcript to review its evidence.')+
  '<div id="recording-status" role="status">'+recordingStatus()+'</div>'+
  '<section class="panel"><header class="section-head"><label class="search">'+icon('search')+'<input id="filter" placeholder="Search meeting titles or households" aria-label="Search meetings"></label></header><div id="records">'+rows(workspace.meetings)+'</div></section>';}
function households(){return pageHead('Households','Find the conversations attached to each client.')+'<section class="panel"><header class="section-head"><h2>'+workspace.clients.length+' households</h2><button class="button secondary" data-client>'+icon('plus')+' Add household</button></header><div class="households">'+workspace.clients.map(c=>'<details><summary><span class="avatar">'+escape(c.name.split(' ').map(p=>p[0]).slice(0,2).join(''))+'</span><span><strong>'+escape(c.name)+'</strong><span class="row-sub">'+escape(c.email||'Email not saved')+'</span></span></summary>'+rows(workspace.meetings.filter(m=>m.client===c.id))+'</details>').join('')+'</div></section>';}
function followups(){return pageHead('Follow-ups','Review drafts linked to a confirmed adviser commitment.')+'<section class="panel"><header class="section-head"><h2>Draft queue</h2><button class="button secondary" data-resource>Add YouTube resource</button></header>'+(workspace.actions.length?'<div class="action-list">'+workspace.actions.map(a=>'<article><span class="action-icon">'+icon('Follow-ups')+'</span><div><strong>'+escape(a.subject)+'</strong><p>'+escape(a.clientName+' · '+a.title)+'</p></div>'+badge(a.status,a.status==='draft'?'sand':'green')+'<button class="button secondary" data-meeting="'+a.meeting+'">Open</button></article>').join('')+'</div>':'<div class="empty">Approve a meeting containing an adviser commitment to send or share something.</div>')+'</section>';}
function voiceEnrollmentPending(enrollment){
  return enrollment?.status==='queued'||enrollment?.status==='running';
}
function voiceEnrollmentStatus(enrollment){
  if(enrollment?.status==='queued') return 'Voice samples uploaded. Waiting for the speech worker.';
  if(enrollment?.status==='running') return 'Creating your voice profile…';
  if(enrollment?.status==='failed') return enrollment.error||'Could not create a voice profile. Record new samples and try again.';
  return '';
}
function watchVoiceEnrollment(){
  const status=app.querySelector('#voice-enrollment-status');
  if(!status||!voiceEnrollmentPending(workspace.voiceEnrollment)) return;
  setTimeout(async()=>{
    if(!status.isConnected) return;
    try{
      const next=await api('workspace');
      if(!status.isConnected) return;
      if(!voiceEnrollmentPending(next.voiceEnrollment)){
        const session=await api('session');
        if(!status.isConnected||!session.user) return;
        user=session.user;workspace=next;render();
        if(next.voiceEnrollment?.status==='complete') notify('Voice profile saved.');
        return;
      }
      workspace=next;
      const message=voiceEnrollmentStatus(next.voiceEnrollment);
      if(status.textContent!==message) status.textContent=message;
    }catch{
      if(!status.isConnected) return;
    }
    watchVoiceEnrollment();
  },4000);
}
function settings(){
  const enrollment=workspace.voiceEnrollment;
  const pending=voiceEnrollmentPending(enrollment);
  const voiceLabel=user.enrolled?'Voice enrolled':hosted||health.voice?'Ready to enroll':'Setting up speaker model';
  const speechLabel=health.speech==='ready'
    ? (hosted?'English transcription ready':'Local English transcription ready')
    : (hosted?'Speech worker offline':'Speech setup in progress');
  return pageHead('Settings','Manage your account and adviser voice profile.')+
    '<div class="setting-grid"><section class="panel pad"><p class="eyebrow">SPEAKER RECOGNITION</p><h2>Adviser voice profile</h2><p class="muted">Record four short prompts. MemoMind uses an encrypted voice profile to suggest speaker labels for your review.</p><p>'+
    badge(voiceLabel,user.enrolled?'green':'sand')+'</p>'+
    (hosted&&health.speech!=='ready'&&!pending?'<p class="muted small">You can record or upload samples now. Enrollment starts when the speech worker reconnects.</p>':'')+
    '<p id="voice-enrollment-status" role="status" class="muted small">'+escape(voiceEnrollmentStatus(enrollment))+'</p>'+
    '<button class="button primary" data-enroll '+(pending||(!hosted&&!health.voice)?'disabled':'')+'>'+(user.enrolled?'Record new samples':'Set up voice profile')+'</button> '+
    (user.enrolled?'<button class="button secondary" data-delete-voice>Delete profile</button>':'')+
    '</section><section class="panel pad"><p class="eyebrow">ACCOUNT</p><h2>'+escape(user.name)+'</h2><p class="muted">'+escape(user.email)+'</p><p>'+
    badge(speechLabel,health.speech==='ready'?'green':'sand')+
    '</p><div class="button-row"><button class="button secondary" data-password>Change password</button><button class="button secondary" data-logout>Sign out</button></div></section></div><section class="panel"><header class="section-head"><h2>Activity log</h2></header><ul class="activity">'+workspace.events.map(x=>'<li>'+escape(x.event)+(x.reason?' · '+escape(x.reason):'')+'<time>'+date(x.created)+'</time></li>').join('')+'</ul></section>';
}
function speakerLabel(role,meeting){
  if(role==='client') return meeting.clientName||'Client';
  return role==='adviser'?'Adviser':'Unconfirmed';
}
function agentReviewContent(result,stale){
  const sections=(result.sections||[]).filter(section=>section.summary);
  const paragraphs=sections.map((section,i)=>{
    const first=section.start, last=section.end;
    const period=Number.isFinite(first)&&Number.isFinite(last)&&last>first&&clock(first)!==clock(last)?clock(first)+'–'+clock(last):'';
    const heading=sections.length>1?'<h3>'+(period?escape(period):'Part '+(i+1))+'</h3>':'';
    return '<section class="agent-phase">'+heading+'<p class="agent-summary">'+escape(section.summary)+'</p></section>';
  }).join('');

  const comparisons=(result.comparisons||[]).filter(row=>row.name?.trim()&&row.metric?.trim()&&row.value?.trim());
  const rows=comparisons.map(row=>{
    const reference=row.start==null?'Line '+row.line:clock(row.start)+' · line '+row.line;
    const source=stale?reference:'<button type="button" class="text-button" data-review-source="'+row.line+'">'+reference+'</button>';
    return '<tr><th scope="row">'+escape(row.name)+'</th><td>'+escape(row.metric)+'</td><td class="sheet-value">'+escape(row.value)+'</td><td>'+source+'</td></tr>';
  }).join('');
  const table=rows?'<section class="agent-comparisons"><h3>Comparisons discussed</h3><div class="table-wrap"><table class="comparison-sheet"><thead><tr><th scope="col">Item</th><th scope="col">Measure</th><th scope="col">Value</th><th scope="col">Source</th></tr></thead><tbody>'+rows+'</tbody></table></div></section>':'';
  return (paragraphs||'<p class="muted">A meeting summary could not be generated from the saved transcript.</p>')+table;
}
function agentReviewPanel(meeting){
  if(!meeting.agentReview) return '';
  const stale=meeting.agentReviewStale||meeting.agentReview.format!==3;
  return '<section class="panel pad agent-review-panel" aria-labelledby="agent-review-title"><h2 id="agent-review-title" tabindex="-1">Agentic Review</h2>'
    +(stale?'<p class="muted small">This review needs an update.</p><div class="agent-review-entry"><button type="button" class="button secondary" data-agent-review>Update review</button></div>':'')
    +'<div class="agent-review-content">'+agentReviewContent(meeting.agentReview,stale)+'</div></section>';
}

function review(m){
  const latest=m.versions[0];
  const editable=(m.status!=='approved'&&m.draftNote===null)||editingReview===m.id;
  const note=m.draftNote??latest?.note??'';
  const noteBody=editable
    ? '<label>Record summary<textarea name="note" rows="8" maxlength="15000" required placeholder="Write the review you want to save.">'+escape(note)+'</textarea></label><button class="text-button" type="button" data-compose>Fill from reviewed statements</button>'
    : '<p class="saved-review-note" tabindex="-1">'+escape(note)+'</p><button class="button secondary" type="button" data-edit-review>Edit</button>';
  return '<div class="page-head"><button class="text-button back" data-screen="Meetings">← Meetings</button><button class="text-button delete-meeting" data-delete-meeting>Delete meeting</button><div class="review-heading"><h1>'+escape(m.title)+'</h1>'+badge(m.status==='approved'?'Approved':'Needs review',m.status==='approved'?'green':'sand')+'</div><p class="muted">'+escape(m.channel)+' · '+date(m.created)+' · Consent recorded'+(m.sample?' · Synthetic sample':'')+'</p></div><form id="review" class="review-grid"><section class="panel pad"><p class="eyebrow">SOURCE EVIDENCE</p><h2>Transcript</h2>'+(m.hasAudio?'<audio id="source" controls preload="metadata" src="/api/v1/meetings/'+m.id+'/audio"></audio>'+(m.speechSpans?.length?'<label class="check skip-pauses"><input type="checkbox" id="skip-pauses" checked> Skip long pauses in playback</label><button type="button" class="text-button" data-download-speech>Download speech-only audio</button>':''):'')+(m.hasAudio&&!m.sample&&m.status!=='approved'?'<p><button class="button secondary" type="button" data-reprocess>Transcribe recording again</button>'+(m.segments.some(row=>row.role==='unconfirmed'&&!row.review)?' <button class="button secondary" type="button" data-recognize-speakers>Recheck speakers</button>':'')+'</p>':'')+(m.segments.length?(editable?'<p class="muted small">Check speaker labels and wording before approval.</p>':''):'<p class="muted small">The recording was saved. Listen to check capture quality or transcribe it again.</p>')+'<details class="original"><summary>Original source transcript</summary>'+m.sourceSegments.map(s=>'<p>'+escape(s.text)+'</p>').join('')+'</details>'+(editable&&m.segments.length?'<div class="source-review-actions"><button class="button secondary" type="button" data-select-all-sources aria-controls="source-segments">Select All</button></div>':'')+'<div class="segments" id="source-segments">'+m.segments.map((s,i)=>'<article class="segment '+s.role+'"><div><button type="button" class="time" data-seek="'+(s.start??'')+'" '+(!m.hasAudio||s.start==null?'disabled':'')+'>'+clock(s.start)+'</button><label><span class="sr-only">Speaker '+(i+1)+'</span><select name="role'+i+'" '+(editable?'':'disabled')+'>'+['adviser','client','unconfirmed'].map(role=>'<option value="'+role+'" '+(role===s.role?'selected':'')+'>'+escape(speakerLabel(role,m))+'</option>').join('')+'</select></label></div><label><span class="sr-only">Transcript '+(i+1)+'</span><textarea name="text'+i+'" maxlength="4000" rows="2" '+(editable?'':'readonly')+'>'+escape(s.text)+'</textarea></label>'+(s.needsText?'<p class="speech-gap">Speech detected here. Play this section and add the missing words.</p>':'')+'<label class="check"><input type="checkbox" name="check'+i+'" '+(s.review?'checked':'')+' '+(editable?'':'disabled')+'> Source reviewed</label></article>').join('')+'</div></section><div class="review-sidebar"><section class="panel pad review-note"><p class="eyebrow">ADVISER REVIEW</p><h2>'+(m.status==='approved'?'Approved note':'Review note')+'</h2>'+noteBody+(!m.agentReview&&m.segments.some(row=>row.text.trim())?'<div class="agent-review-entry"><button type="button" class="button secondary" data-agent-review>Agentic Review</button><p class="muted small">Summarize the discussion and see any comparisons.</p></div>':'')+(editable?'<p class="error" role="alert"></p><div class="button-row"><button class="button primary" type="submit">Save review</button></div>':'')+(latest?'<p><a class="text-button" href="/api/v1/meetings/'+m.id+'/export">Download evidence JSON</a></p><details><summary>Approved versions ('+m.versions.length+')</summary>'+m.versions.map(v=>'<article class="version"><strong>Version '+v.version+'</strong><p>'+escape(v.note)+'</p><code>'+escape(v.digest.slice(0,16))+'</code></article>').join('')+'</details>':'')+'</section><div id="agent-review-slot">'+agentReviewPanel(m)+'</div></div></form>'+(m.actions.length?'<section class="panel pad drafts"><h2>Suggested follow-ups</h2>'+m.actions.map(a=>'<article><div><strong>'+escape(a.subject)+'</strong><p class="muted">“'+escape(a.source)+'”</p></div>'+badge(a.status,a.status==='draft'?'sand':'green')+(a.status==='draft'?'<button class="button secondary" data-draft="'+a.id+'">Review draft</button>':'')+'</article>').join('')+'</section>':'');
}
function render(){
  const content=selected?review(selected):({Desk:desk,Meetings:meetingsView,Households:households,'Follow-ups':followups,Settings:settings}[screen])();
  app.innerHTML='<div class="layout"><aside>'+brand+'<nav aria-label="Workspace">'+['Desk','Meetings','Households','Follow-ups','Settings'].map(nav).join('')+'</nav><div class="side-foot">'+icon('lock')+' Local workspace<span>Private to this device</span></div></aside><div class="right"><header class="top"><span class="breadcrumb">Workspace <span>/</span> '+escape(selected?'Meeting review':screen)+'</span><div><button class="button primary" data-new>'+icon('plus')+' New meeting</button><button class="avatar user-avatar" data-screen="Settings" aria-label="Account settings">'+escape(user.name.split(' ').map(p=>p[0]).slice(0,2).join(''))+'</button></div></header><main id="main">'+content+'</main></div></div>';
  app.querySelector('#filter')?.addEventListener('input',e=>{
    const term=e.target.value.trim().toLowerCase();
    app.querySelector('#records').innerHTML=rows(workspace.meetings.filter(m=>(m.title+' '+m.clientName).toLowerCase().includes(term)));
  });
  watchRecordingUploads();
  watchVoiceEnrollment();
  const audio=app.querySelector('#source'), skip=app.querySelector('#skip-pauses');
  if(audio&&skip){
    const spans=selected.speechSpans;
    audio.addEventListener('timeupdate',()=>{
      if(!skip.checked||audio.paused||audio.seeking) return;
      const at=audio.currentTime*1000;
      let last=0;
      for(const [start,end] of spans){
        if(at>=last+380&&at<start-380&&start-last>=1800){
          audio.currentTime=(start-280)/1000;
          return;
        }
        if(at<end) return;
        last=end;
      }
    });
  }
  const form=app.querySelector('#review');
  if(form){
    const selectAll=form.querySelector('[data-select-all-sources]');
    if(selectAll){
      const sourceChecks=[...form.querySelectorAll('#source-segments input[type="checkbox"]')];
      const update=()=>{selectAll.disabled=sourceChecks.every(check=>check.checked);};
      selectAll.onclick=()=>{
        for(const check of sourceChecks) check.checked=true;
        update();
        notify('All sources marked as reviewed.');
      };
      for(const check of sourceChecks) check.addEventListener('change',update);
      update();
    }
    const compose=form.querySelector('[data-compose]');
    if(compose){
      const record=selected;
      const fromForm=fd=>record.segments.map((s,i)=>({...s,role:fd.get('role'+i),text:fd.get('text'+i),review:fd.get('check'+i)==='on'}));
      compose.onclick=()=>{form.elements.note.value=fromForm(new FormData(form)).filter(s=>s.review).map(s=>speakerLabel(s.role,record)+': '+s.text).join('\n');};
      useForm(form,async data=>{
        const note=data.get('note').trim();
        if(!note) throw new Error('Write a note before saving.');
        const segments=fromForm(data);
        const approve=segments.length>0&&segments.every(segment=>segment.review&&segment.text.trim());
        const saved=await api('meetings/'+record.id+'/review',{segments,note,revision:record.revision,approve});
        if(!form.isConnected) return;
        selected=saved;
        editingReview=null;
        render();
        app.querySelector('.saved-review-note').focus({preventScroll:true});
        notify('Review saved.');
        await refresh().catch(()=>{});
      });
    }

  }
}
function householdDialog(startMeeting=false){
  makeDialog('Add household','<form><label>Household name<input name="name" required maxlength="100"></label><label>Client email <small>Optional</small><input type="email" name="email" maxlength="254"></label><p class="error" role="alert"></p><button type="submit" class="button primary">Save household</button></form>');
  useForm(dialog.querySelector('form'),async fd=>{const created=await api('clients',Object.fromEntries(fd));dialog.close();await refresh();render();if(startMeeting) capture(created.id);else notify('Household added.');});
}
const languageOptions = [
  ['auto','Detect languages automatically'],['hinglish','Hindi and English'],['gujenglish','Gujarati and English'],
  ['marenglish','Marathi and English'],['tamenglish','Tamil and English'],['hi','Hindi'],['gu','Gujarati'],
  ['mr','Marathi'],['ta','Tamil'],['en','English']
];
function languageField(){
  return '<label>Spoken languages<select name="languages">'+languageOptions.map(([code,label])=>'<option value="'+code+'">'+label+'</option>').join('')+'</select><small>Transcript output is in English.</small></label>';
}
function speechSettings(){
  return languageField()+(health.detailed?'<label>Saved transcript quality<select name="quality"><option value="detail">Higher accuracy</option><option value="standard">Faster</option></select></label>':'')+
    '<label class="check"><input type="checkbox" name="clientOnly" value="true"> Only the client speaks in this recording</label>';
}
function recorder(onClip,onStatus,onError,until,{input=true,shared,onMeter,onElapsed,onDevice,makeCaptions}={}){
  let stream,mic,mixer,rec,parts=[],timer,ticker,stopMeter,live,closed=false,begun=0,last=0,paused=0,bytes=0;
  const limit=20*1024*1024;
  function elapsed(){return paused+(begun?performance.now()-begun:0);}
  function stop(){
    clearTimeout(timer);clearInterval(ticker);stopMeter?.();stopMeter=null;
    if(rec&&rec.state!=='inactive')rec.stop();
    if(closed) live?.cancel();
    stream?.getTracks().forEach(track=>track.stop());
    if(mic!==stream) mic?.getTracks().forEach(track=>track.stop());
    shared?.getTracks().forEach(track=>track.stop());
    if(mixer){void mixer.close().catch(()=>{});mixer=null;}
  }
  return {async start(){
    try{
      if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder) throw new Error('Microphone capture requires a supported browser and microphone permission.');
      mic=await navigator.mediaDevices.getUserMedia({audio:input});
      stream=mic;
      if(closed){stop();return;}
      onDevice?.(mic.getAudioTracks()[0]);
      if(shared){
        mixer=new AudioContext();
        const output=mixer.createMediaStreamDestination();
        mixer.createMediaStreamSource(mic).connect(output);
        mixer.createMediaStreamSource(new MediaStream(shared.getAudioTracks())).connect(output);
        stream=output.stream;
        await mixer.resume();
        if(closed){stop();return;}
        shared.getAudioTracks()[0].addEventListener('ended',stop,{once:true});
      }
      if(onMeter){
        try {
          stopMeter=await monitorMicrophone(stream,level=>{if(rec?.state==='recording') onMeter(level);});
        } catch {onMeter(null);}
        if(closed){stop();return;}
      }
      if(makeCaptions) {try {live=await makeCaptions(stream);} catch {live=null;} if(closed){stop();return;}}
      const supported=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(type=>MediaRecorder.isTypeSupported(type));
      rec=new MediaRecorder(stream,{...(supported?{mimeType:supported}:{}),audioBitsPerSecond:64000});
      rec.ondataavailable=event=>{
        if(!event.data.size) return;
        bytes+=event.data.size;
        if(bytes>limit){closed=true;stop();onError(new Error('Recording exceeds 20 MiB. Try a shorter recording.'));return;}
        parts.push(event.data);
      };
      rec.onstop=()=>{
        if(closed)return;
        const type=rec.mimeType||'audio/webm';
        if(!parts.length){onError(new Error('No microphone audio was captured. Try another input.'));return;}
        const extension=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':'webm';
        onClip(new File(parts,'meeting.'+extension,{type}),Math.max(last,elapsed()),live?.finish());
      };
      rec.onerror=()=>{closed=true;stop();onError(new Error('Microphone recording was interrupted.'));};
      rec.start(1000);
      live?.resume();
      begun=performance.now();
      ticker=setInterval(()=>{last=elapsed();onElapsed?.(last);},100);
      timer=setTimeout(stop,until);
      onStatus('Recording');
    }catch(e){stop();if(!closed) onError(e);}
  },pause(){
    if(rec?.state==='recording'){paused=elapsed();begun=0;live?.pause();rec.pause();onStatus('Paused');}
    else if(rec?.state==='paused'){rec.resume();live?.resume();begun=performance.now();onStatus('Recording');}
  },finish:stop,stop(){closed=true;stop();}};
}
function capture(clientId=''){
  if(!workspace.clients.length) return householdDialog(true);
  makeDialog('New meeting','<form><label>Meeting title<input name="title" required maxlength="160" placeholder="Annual planning review"></label><label>Client name<input name="clientName" maxlength="100" placeholder="Client name for this meeting"></label><div class="form-grid"><label>Household<select name="client">'+workspace.clients.map(c=>'<option value="'+c.id+'" '+(c.id===clientId?'selected':'')+'>'+escape(c.name)+'</option>').join('')+'</select></label><label>Channel<select name="channel"><option>In person</option><option>Online</option><option>Phone</option><option>Import</option><option>Manual</option></select></label></div><label>Capture method<select id="mode"><option value="mic">Microphone</option><option value="upload">Audio upload</option><option value="text">Transcript or notes</option></select></label><label class="check"><input name="consent" type="checkbox" value="true" required> I confirmed permission to capture and process this conversation.</label><div id="capture-input"></div><p class="error" role="alert"></p><button type="submit" class="button primary">Save for review</button></form>');
  const f=dialog.querySelector('form'),input=f.querySelector('#capture-input'),mode=f.querySelector('#mode');
  if(hosted&&health.speech!=='ready'){
    const hint=document.createElement('p');
    hint.className='muted small';
    hint.textContent='Live captions are offline. Record or upload now, and transcription will start when the speech worker reconnects.';
    mode.closest('label').after(hint);
  }
  let clip,receipt,receiptClient,playbackUrl,liveComplete;
  const warnDiscard=()=>{
    const state=f.querySelector('.record-card')?.dataset.state;
    return !(clip||state==='recording'||state==='paused')||window.confirm('Discard this unsaved recording?');
  };
  const onCancel=event=>{if(!warnDiscard()) event.preventDefault();};
  dialog.addEventListener('cancel',onCancel);
  dialog.querySelector('.close').onclick=()=>{if(warnDiscard()) dialog.close();};
  dialog.addEventListener('close',()=>{dialog.removeEventListener('cancel',onCancel);if(playbackUrl) URL.revokeObjectURL(playbackUrl);},{once:true});
  const getConsent=async()=>{receiptClient=f.elements.client.value;receipt=(await api('consent',{client:receiptClient,granted:true})).id;};
  function fields(){
    activeCapture?.stop();activeCapture=null;clip=null;
    if(playbackUrl){URL.revokeObjectURL(playbackUrl);playbackUrl=null;}
    if(mode.value==='text'){input.innerHTML='<label>Paste English transcript or notes<textarea name="transcript" rows="5" placeholder="Client: I want to revisit my retirement plan."></textarea></label><label>Or import a transcript file<input id="caption" type="file" accept=".vtt,.srt,.txt"></label>';return;}
    if(mode.value==='upload'){input.innerHTML='<label>Audio file<input id="upload" type="file" accept="audio/*,.m4a,.webm" required></label>'+speechSettings()+'<p class="muted small">Up to 21 minutes and 20 MiB.'+(hosted?' The recording is saved to your private workspace.':' Processing stays on this device.')+'</p>';return;}
    input.innerHTML=speechSettings()+'<div class="mic-choice"><label>Microphone input<select id="mic-device"><option value="">System default microphone</option></select></label><button class="button secondary" type="button" id="test-mic">Check input</button></div><div class="record-card" data-state="idle"><div class="record-bar"><div class="live-status"><span class="record-dot" aria-hidden="true"></span><strong id="mic-state" role="status">Microphone off</strong></div><div class="waveform" aria-hidden="true">'+Array.from({length:24},()=>'<span></span>').join('')+'</div><time id="elapsed">00:00</time></div><p class="mic-hint" id="mic-hint">Place the microphone between both speakers, then check that it responds to each voice.</p><div class="record-controls"><button class="button primary" type="button" id="start">Start recording</button><button class="button secondary" type="button" id="pause" disabled>Pause</button><button class="button secondary" type="button" id="finish" disabled>Stop</button></div></div><section class="live-caption-box" hidden><p class="eyebrow">LIVE TRANSCRIPT · ENGLISH</p><p class="caption-status" role="status"></p><div class="caption-text"></div></section><div id="clip-preview" hidden></div>';
    const start=input.querySelector('#start'),pause=input.querySelector('#pause'),finish=input.querySelector('#finish'),state=input.querySelector('#mic-state'),card=input.querySelector('.record-card'),hint=input.querySelector('#mic-hint'),time=input.querySelector('#elapsed'),device=input.querySelector('#mic-device'),test=input.querySelector('#test-mic'),preview=input.querySelector('#clip-preview');
    const roomGain=document.createElement('label');roomGain.className='check room-gain';
    const boost=document.createElement('input');boost.type='checkbox';boost.checked=true;
    roomGain.append(boost,' Boost quiet microphone input');input.querySelector('.mic-choice').after(roomGain);
    const shareTab=document.createElement('input');
    if(navigator.mediaDevices?.getDisplayMedia){
      shareTab.type='checkbox';
      const tabAudio=document.createElement('label');tabAudio.className='check room-gain';
      tabAudio.append(shareTab,' Include audio from a browser call tab');
      roomGain.after(tabAudio);
    }
    const bars=[...input.querySelectorAll('.waveform span')];
    const liveBox=input.querySelector('.live-caption-box'),liveText=liveBox.querySelector('.caption-text'),liveStatus=liveBox.querySelector('.caption-status');
    const submit=f.querySelector('[type=submit]');
    const defaultHint=hint.textContent;
    const meter=level=>{
      const values=level?.history||[];
      bars.forEach((bar,i)=>bar.style.setProperty('--level',String(values[i]||0)));
      const message=!level?'Signal meter unavailable. You can still check the saved audio.':level.clipping?'Input is clipping. Move the microphone farther away.':level.quiet?'Very quiet input. If someone is speaking, try moving the microphone closer.':'Microphone signal detected.';
      if(hint.textContent!==message) hint.textContent=message;
    };
    const resting=()=>{
      start.disabled=false;test.disabled=false;device.disabled=false;boost.disabled=false;mode.disabled=false;
      pause.disabled=true;finish.disabled=true;submit.disabled=false;
    };
    listMicrophones(device).catch(()=>{});
    test.onclick=async()=>{
      if(card.dataset.state==='checking'){activeCapture?.stop();activeCapture=null;resting();card.dataset.state='idle';state.textContent='Microphone off';hint.textContent=defaultHint;test.textContent='Check input';return;}
      if(!navigator.mediaDevices?.getUserMedia){error(f,'Microphone access is unavailable in this browser.');return;}
      let stream,cleanup,closed=false;
      activeCapture={stop(){closed=true;cleanup?.();stream?.getTracks().forEach(track=>track.stop());}};
      start.disabled=true;device.disabled=true;boost.disabled=true;
      card.dataset.state='checking';state.textContent='Checking input';hint.textContent='Speak one at a time to check both voices.';test.textContent='Stop check';
      try{
        stream=await navigator.mediaDevices.getUserMedia({audio:meetingInput(device.value,boost.checked)});
        if(closed){stream.getTracks().forEach(track=>track.stop());return;}
        listMicrophones(device).catch(()=>{});
        cleanup=await monitorMicrophone(stream,meter);
        if(closed) cleanup();
      }catch(e){if(!closed){activeCapture?.stop();activeCapture=null;resting();card.dataset.state='idle';state.textContent='Microphone off';test.textContent='Check input';hint.textContent=defaultHint;error(f,e);}}
    };
    start.onclick=async()=>{
      if(!f.elements.consent.checked){error(f,'Confirm participant consent before opening the microphone.');return;}
      activeCapture?.stop();clip=null;liveComplete=null;start.disabled=true;test.disabled=true;device.disabled=true;boost.disabled=true;mode.disabled=true;submit.disabled=true;error(f,'');
      preview.hidden=true;preview.replaceChildren();
      if(playbackUrl){URL.revokeObjectURL(playbackUrl);playbackUrl=null;}
      time.textContent='00:00';state.textContent='Opening microphone';card.dataset.state='opening';
      let shared;
      try{
        if(shareTab.checked){
          shared=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true});
          if(!shared.getAudioTracks().length) throw new Error('Choose the call tab and turn on Share tab audio.');
        }
        if(dialog.open&&input.contains(start)){
          await getConsent();
          if(hosted) health=await api('health').catch(()=>health);
        }
      }catch(e){
        shared?.getTracks().forEach(track=>track.stop());
        error(f,e);resting();state.textContent='Microphone off';card.dataset.state='idle';return;
      }
      if(!dialog.open||!input.contains(start)){shared?.getTracks().forEach(track=>track.stop());resting();return;}
      const liveEnabled=health.speech==='ready';
      if(liveEnabled){liveText.replaceChildren();liveStatus.textContent='Waiting for speech…';liveBox.hidden=false;}else liveBox.hidden=true;
      activeCapture=recorder((file,length,completed)=>{
          clip=file;liveComplete=completed;time.textContent=formatTime(length);state.textContent='Recording saved in this tab';card.dataset.state='ready';resting();
          playbackUrl=URL.createObjectURL(file);
          const audio=document.createElement('audio');audio.controls=true;audio.preload='metadata';audio.src=playbackUrl;
          const link=document.createElement('a');link.className='text-button';link.href=playbackUrl;link.download=file.name;link.textContent='Download recording';
          preview.replaceChildren(audio,link);preview.hidden=false;
          hint.textContent='Play the recording to confirm both people are audible before processing.';
        },text=>{
          state.textContent=text;card.dataset.state=text.toLowerCase();pause.disabled=false;finish.disabled=false;
          pause.textContent=text==='Paused'?'Resume':'Pause';
          if(text==='Paused')hint.textContent='Recording is paused. Resume when both speakers are ready.';
        },e=>{error(f,e);resting();card.dataset.state='idle';state.textContent='Microphone off';hint.textContent=defaultHint;},21*60*1000,
        {input:meetingInput(device.value,boost.checked),shared,onMeter:meter,onElapsed:ms=>time.textContent=formatTime(ms),
         onDevice:()=>listMicrophones(device).catch(()=>{}),
         makeCaptions:liveEnabled?async stream=>{
           try{return await openCaptions(stream,{receipt,languages:f.elements.languages.value,
             onCaption:rows=>{
               if(rows.length){
                 liveStatus.textContent='Draft captions · check wording after recording';
                 for(const row of rows){
                   const line=document.createElement('p');
                   line.textContent=clock(row.start)+' · '+(row.text||'Speech detected. Review this part of the audio.');
                   liveText.append(line);
                 }
                 while(liveText.children.length>10)liveText.firstElementChild.remove();
                 liveText.scrollTop=liveText.scrollHeight;
               }
             },
             onDelay:()=>{liveStatus.textContent='Live captions paused. The recording is still being captured.';}
           });} catch(e){liveStatus.textContent='Live captions unavailable. The recording can still be transcribed.';throw e;}
         }:undefined});
      activeCapture.start();
    };
    pause.onclick=()=>activeCapture?.pause();finish.onclick=()=>{finish.disabled=true;pause.disabled=true;activeCapture?.finish();};
  }
  let previousMode=mode.value;
  mode.onchange=()=>{if(!warnDiscard()){mode.value=previousMode;return;}previousMode=mode.value;fields();};
  fields();
  useForm(f,async(data,form,button)=>{
    let result;
    if(mode.value==='text'){
      const file=form.querySelector('#caption').files[0];
      if(file&&file.size>500000) throw new Error('Choose a transcript under 500 KB.');
      const lines=(file?await file.text():data.get('transcript')).trim();
      if(!lines) throw new Error('Paste a transcript or choose a file.');
      const segments=file&&/\.(vtt|srt)$/i.test(file.name)?parseCaptions(lines).map(s=>({role:/^adviser$/i.test(s.speakerLabel)?'adviser':/^client$/i.test(s.speakerLabel)?'client':'unconfirmed',text:s.text,start:s.startMs,end:s.endMs})):
        lines.split(/\r?\n/).filter(s=>s.trim()).map(line=>{
          const prefix=/^(client|adviser|advisor)\s*:\s*/i.exec(line.trim());
          return {text:prefix?line.trim().slice(prefix[0].length):line.trim(),role:prefix?(prefix[1].toLowerCase()==='client'?'client':'adviser'):'unconfirmed'};
        });
      result=await api('meetings',{title:data.get('title'),client:data.get('client'),clientName:data.get('clientName'),channel:data.get('channel'),consent:data.get('consent')==='true',segments});
    } else {
      const file=mode.value==='mic'?clip:form.querySelector('#upload').files[0];
      if(!file) throw new Error('Stop the microphone recording or choose an audio file first.');
      if(mode.value==='mic'&&receiptClient!==data.get('client')) throw new Error('Record again after changing the household.');
      if(mode.value==='upload') await getConsent();
      data.set('receipt',receipt);
      const original=button.textContent;button.textContent=hosted?'Uploading recording…':'Transcribing on this device…';
      try{
        if(hosted){
          const metadata={...Object.fromEntries(data),consent:true,clientOnly:data.get('clientOnly')==='true'};
          await uploadSpeech('meeting',[file],metadata);
          dialog.close();selected=null;screen='Meetings';
          workspace.uploads=[...(workspace.uploads||[]),{title:metadata.title,status:'queued'}];
          render();
           notify('Recording uploaded and queued for transcription.');
          return;
        }else{
          data.set('audio',file);notify('Processing audio locally. Keep this tab open.');
          if(mode.value==='mic'&&liveComplete){const samples=await liveComplete;if(samples)data.set('liveSamples',String(samples));}
          result=await api('meetings',data);
        }
      }finally{button.textContent=original;}
    }
    dialog.close();await refresh();selected=await api('meetings/'+result.id);screen='Meetings';render();notify(selected.segments.length?'Meeting ready for review.':'Recording kept. Try transcribing it again from the review page.');
  });
}
const prompts=['I am recording this voice sample to identify my speech during meetings.','We can compare the two timelines at our next review.','The client may need three lakh rupees within two years.','I will share the meeting notes after I review them.'];
function enroll(){
  makeDialog('Set up your adviser voice','<form><p class="muted">Record or upload four separate samples of up to 20 seconds and 20 MiB each. '+(hosted?'Samples are uploaded privately for processing and removed after enrollment. The encrypted voice profile is saved to your account.':'The recordings are processed locally and discarded after the encrypted profile is created.')+'</p><label class="check"><input type="checkbox" name="consent" value="true" required> Use my voice for speaker suggestions.</label><div id="prompts">'+prompts.map((p,i)=>'<article class="prompt"><span>'+escape(p)+'</span><button type="button" class="button secondary" data-sample="'+i+'">Record</button><label>Or choose a sample<input type="file" data-sample-file="'+i+'" accept="audio/*,.m4a,.webm"></label></article>').join('')+'</div><p class="error" role="alert"></p><button type="submit" class="button primary">Save voice profile</button></form>');
  const form=dialog.querySelector('form'),samples=new Map();
  let recording=false;
  form.querySelectorAll('[data-sample-file]').forEach(input=>input.onchange=()=>{
    const index=Number(input.dataset.sampleFile),file=input.files[0];
    if(!file) return;
    if(file.size>20*1024*1024){input.value='';error(form,'Choose a voice sample up to 20 MiB.');return;}
    samples.set(index,file);
    error(form,'');
  });
  form.querySelectorAll('[data-sample]').forEach(button=>button.onclick=()=>{
    const index=Number(button.dataset.sample);
    if(recording&&button.classList.contains('recording')){activeCapture?.finish();return;}
    if(recording) return;
    if(!form.elements.consent.checked){error(form,'Confirm voice processing before recording.');return;}
    recording=true;button.disabled=true;error(form,'');
    const reset=()=>{recording=false;button.disabled=false;button.classList.remove('recording');button.textContent=samples.has(index)?'Record again':'Record';};
    activeCapture=recorder(file=>{samples.set(index,file);reset();notify('Sample '+(index+1)+' captured.');},
      ()=>{button.disabled=false;button.classList.add('recording');button.textContent='Stop';},
      e=>{reset();error(form,e);},15000);
    activeCapture.start();
  });
  useForm(form,async(data,form,button)=>{
    if(recording||samples.size!==4) throw new Error('Record or choose all four samples.');
    const label=button.textContent;
    try{
      if(hosted){
        button.textContent='Uploading voice samples…';
         await uploadSpeech('enroll',[...samples.values()],{consent:data.get('consent')==='true'});
         workspace.voiceEnrollment={status:'queued'};
         dialog.close();render();notify('Voice samples uploaded and queued for enrollment.');
         return;
      }else{
        for(const clip of samples.values()) data.append('sample',clip);
        await api('voice',data);
      }
      user={...user,enrolled:true};dialog.close();await refresh();render();notify('Voice profile saved.');
    }finally{button.textContent=label;}
  });
}
function resource(){
  makeDialog('Add YouTube resource','<form><label>Title used in conversations<input name="title" required maxlength="160"></label><label>YouTube video URL<input type="url" name="url" required></label><p class="error" role="alert"></p><button type="submit" class="button primary">Save resource</button></form>');
  useForm(dialog.querySelector('form'),async fd=>{await api('resources',Object.fromEntries(fd));dialog.close();notify('Resource saved to your private library.');});
}
function draft(a){
  const client=workspace.clients.find(c=>c.id===selected.client);
  makeDialog('Review follow-up email','<form><blockquote>'+escape(a.source)+'</blockquote><label>Recipient<input type="email" name="recipient" required value="'+escape(client?.email||'')+'"></label><label>Subject<input name="subject" required maxlength="160" value="'+escape(a.subject)+'"></label>'+(a.kind==='video'?'<label>Verified YouTube URL<input type="url" name="url" value="'+escape(a.url)+'" required></label>'+(a.url?'<p><a href="'+escape(a.url)+'" target="_blank" rel="noopener noreferrer">Check suggested video</a></p>':'<p><a href="https://www.youtube.com/" target="_blank" rel="noopener noreferrer">Find a matching video on YouTube</a></p>'):'')+'<label>Email body<textarea name="body" maxlength="5000" rows="7" required>'+escape(a.body)+'</textarea></label><label class="check"><input type="checkbox" name="approved" required> I checked the recipient and approve this draft for handoff.</label><p class="error" role="alert"></p><button type="submit" class="button primary">Approve and open email app</button></form>');
  useForm(dialog.querySelector('form'),async data=>{
    const out=await api('actions/'+a.id+'/approve',{...Object.fromEntries(data),approve:data.get('approved')==='on'});
    dialog.close();const anchor=document.createElement('a');anchor.href=out.mailto;anchor.click();
    selected=await api('meetings/'+selected.id);await refresh();render();notify('Approved draft handed off to your email app.');
  });
}
app.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  try{
    if(b.dataset.screen){
      screen=b.dataset.screen;selected=null;editingReview=null;
      if(screen==='Settings'){
        await refresh();
        if(hosted){const session=await api('session');if(session.user) user=session.user;}
      }
      render();
    }
    if(b.dataset.meeting){editingReview=null;selected=await api('meetings/'+b.dataset.meeting);screen='Meetings';render();window.scrollTo(0,0);}
    if(b.hasAttribute('data-edit-review')){
      editingReview=selected.id;
      render();
      app.querySelector('#review textarea[name="note"]').focus({preventScroll:true});
    }
    if(b.hasAttribute('data-new')){
      if(hosted) health=await api('health').catch(()=>health);
      capture();
    }
    if(b.hasAttribute('data-client')) householdDialog();
    if(b.hasAttribute('data-resource')) resource();
    if(b.hasAttribute('data-enroll')) enroll();
    if(b.hasAttribute('data-delete-voice')){
      makeDialog('Delete your voice profile','<form><p>This removes the stored voice profile. Existing meeting records keep their reviewed labels.</p><p class="error" role="alert"></p><button type="submit" class="button primary">Delete voice profile</button></form>');
      useForm(dialog.querySelector('form'),async()=>{await api('voice',null,'DELETE');user={...user,enrolled:false};dialog.close();await refresh();render();});
    }
    if(b.hasAttribute('data-password')){
      makeDialog('Change password','<form><p class="muted">Changing your password signs you out of every session.</p><label>Current password<input type="password" name="currentPassword" autocomplete="current-password" required minlength="12" maxlength="128"></label><label>New password<input type="password" name="newPassword" autocomplete="new-password" required minlength="12" maxlength="128"></label><label>Confirm new password<input type="password" name="confirmation" autocomplete="new-password" required minlength="12" maxlength="128"></label><p class="error" role="alert"></p><button type="submit" class="button primary">Change password</button></form>');
      useForm(dialog.querySelector('form'),async data=>{
        const currentPassword=data.get('currentPassword'),newPassword=data.get('newPassword');
        if(newPassword!==data.get('confirmation')) throw new Error('The new passwords do not match.');
        await api('password',{currentPassword,newPassword});
        dialog.close();user=null;workspace=null;selected=null;editingReview=null;
        auth();notify('Password updated. Sign in with your new password.');
      });
    }
    if(b.hasAttribute('data-logout')){await api('logout',{});user=null;workspace=null;selected=null;auth();}
    if(b.dataset.seek){const audio=app.querySelector('#source');audio.currentTime=Number(b.dataset.seek)/1000;await audio.play();}
    if(b.dataset.reviewSource){
      const row=app.querySelector('#source-segments')?.children[Number(b.dataset.reviewSource)-1];
      if(row){
        row.querySelector('textarea')?.focus({preventScroll:true});
        row.scrollIntoView({block:'center'});
      }
    }
    if(b.hasAttribute('data-agent-review')){
      const record=selected, caption=b.textContent;
      b.disabled=true;b.textContent='Reviewing transcript…';
      try{
        let result=await api('meetings/'+record.id+'/agentic-review',{revision:record.revision});
        if(result.pending) b.textContent='Waiting for AI worker…';
        for(let attempt=0;result.pending&&attempt<20&&selected?.id===record.id;attempt++){
          await new Promise(resolve=>setTimeout(resolve,3000));
          result=await api('jobs/'+result.job);
        }
        if(result.pending){
          if(selected?.id===record.id) notify('Review queued. Open this meeting again after the worker finishes.');
          return;
        }
        const review=result.review;
        if(selected?.id===record.id&&selected.revision===record.revision){
          selected.agentReview=review;
          selected.agentReviewStale=false;
          const slot=app.querySelector('#agent-review-slot');
          slot.innerHTML=agentReviewPanel(selected);
          app.querySelector('.review-note .agent-review-entry')?.remove();
          slot.querySelector('h2').focus();

        }
      }finally{b.disabled=false;b.textContent=caption;}
    }
    if(b.hasAttribute('data-download-speech')){
      const record=selected;
      b.disabled=true;
      try{await downloadSpeechAudio('/api/v1/meetings/'+record.id+'/audio',record.speechSpans,record.title);}
      finally{b.disabled=false;}
    }
    if(b.hasAttribute('data-delete-meeting')){
      const record=selected;
      makeDialog('Delete this meeting?','<form><p><strong>'+escape(record.title)+'</strong></p><p>Deleting this meeting removes its recording, transcript, approved notes, and follow-up drafts from MemoMind. The activity log will record the deletion.</p><div class="button-row"><button type="button" class="button secondary" data-dismiss>Cancel</button><button type="submit" class="button danger">Continue</button></div><p class="error" role="alert"></p></form>');
      dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
      useForm(dialog.querySelector('form'),async()=>{
        const {token}=await api('meetings/'+record.id+'/delete-intent',{confirm:true,revision:record.revision});
        makeDialog('Confirm permanent deletion','<form><p>This is the final confirmation for <strong>'+escape(record.title)+'</strong>.</p><label>Reason for deleting this meeting<textarea name="reason" rows="3" required maxlength="500"></textarea></label><div class="button-row"><button type="button" class="button secondary" data-dismiss>Cancel</button><button type="submit" class="button danger">Delete meeting permanently</button></div><p class="error" role="alert"></p></form>');
        dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
        useForm(dialog.querySelector('form'),async data=>{
          const reason=data.get('reason').trim();
          if(!reason) throw new Error('Enter a reason for deleting this meeting.');
          await api('meetings/'+record.id,{token,reason},'DELETE');
          dialog.close();selected=null;screen='Meetings';await refresh();render();notify('Meeting deleted.');
        });
      });
    }
    if(b.hasAttribute('data-recognize-speakers')){
      const record=selected, original=b.textContent;
      b.disabled=true;b.textContent='Checking voices…';
      try{
        let result=await api('meetings/'+record.id+'/recognize-speakers',{revision:record.revision});
        if(result.pending){
          const completed=await waitForSpeech(result.id);
          result={...completed,meeting:await api('meetings/'+completed.id)};
        }
        if(selected?.id!==record.id) return;
        selected=result.meeting;
        const form=app.querySelector('#review');
        selected.segments.forEach((row,i)=>{
          const field=form?.elements['role'+i];
          if(field?.value==='unconfirmed'&&!form.elements['check'+i].checked){
            field.value=row.role;
            const card=field.closest('.segment');
            card.classList.remove('adviser','client','unconfirmed');
            card.classList.add(row.role);
          }
        });
        const summary=result.changed===1?'1 speaker label suggested.':result.changed+' speaker labels suggested.';
        notify(result.changed?summary:'No confident new matches. Review the remaining speaker labels.');
      }finally{b.disabled=false;b.textContent=original;}
    }
    if(b.hasAttribute('data-reprocess')){
      const record=selected;
      makeDialog('Transcribe recording again','<form><p class="muted">Use the original audio to create a fresh draft. This replaces the current draft text and labels.</p>'+speechSettings()+'<p class="error" role="alert"></p><button type="submit" class="button primary">Transcribe recording</button></form>');
      useForm(dialog.querySelector('form'),async (data,form,button)=>{
        const original=button.textContent;button.textContent='Finishing transcript…';
        try{
          const result=await api('meetings/'+record.id+'/reprocess',{revision:record.revision,languages:data.get('languages'),quality:data.get('quality'),clientOnly:data.get('clientOnly')==='true'});
          selected=result.pending?await api('meetings/'+(await waitForSpeech(result.id)).id):result;
        }
        finally{button.textContent=original;}
        dialog.close();await refresh();render();notify('New transcript ready for review.');
      });
    }
    if(b.dataset.draft)draft(selected.actions.find(a=>a.id===b.dataset.draft));
  }catch(e){notify(e.message);}
});
try{const session=await api('session');hosted=session.hosted===true;user=session.user;if(user){await refresh();history.replaceState({},'','/workspace');render();}else auth(location.pathname!=='/login');}
catch {
  app.innerHTML='<div class="auth-layout"><section class="auth-art">'+brand+'</section><main id="main" class="auth-main"><div><h1>Workspace unavailable</h1><p class="muted">This page could not connect to the MemoMind backend.</p><button type="button" class="button primary" id="retry-connection">Try again</button></div></main></div>';
  app.querySelector('#retry-connection').onclick=()=>location.reload();
}
