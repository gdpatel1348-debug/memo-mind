const segments=[
  {speaker:'Kavya Shah',time:0,text:'I would like to retire by sixty and keep a year of expenses aside.'},
  {speaker:'Adviser',time:4.744,text:'I will prepare a comparison of the two retirement timelines.'},
  {speaker:'Kavya Shah',time:9.137,text:'Please send me the comparison before our next meeting.'},
  {speaker:'Adviser',time:12.956,text:'We can review both scenarios together next month.'}
];
const audio=document.querySelector('audio');
const note=document.querySelector('#sample-note');
const status=document.querySelector('#sample-status');
const key='memomind-synthetic-demo-note';
const checks=[];
for(const segment of segments){
  const row=document.createElement('article');
  row.className='segment '+(segment.speaker==='Adviser'?'adviser':'client');
  row.innerHTML='<div><button type="button" class="time"></button><strong></strong></div><p></p><label class="check"><input type="checkbox"> Source reviewed</label>';
  const seek=row.querySelector('button');
  seek.textContent='0:'+String(Math.floor(segment.time)).padStart(2,'0');
  seek.onclick=()=>{audio.currentTime=segment.time;void audio.play().catch(()=>{});};
  row.querySelector('strong').textContent=segment.speaker;
  row.querySelector('p').textContent=segment.text;
  const check=row.querySelector('input');
  check.setAttribute('aria-label','Source reviewed at '+seek.textContent);
  checks.push(check);
  document.querySelector('#sample-transcript').append(row);
}
document.querySelector('#sample-select-all').onclick=()=>{
  for(const check of checks) check.checked=true;
  status.textContent='All sample sources selected.';
};

function editor(value=''){
  note.innerHTML='<form><label>Record summary<textarea rows="6" maxlength="15000" required></textarea></label><button type="button" class="text-button">Fill from reviewed statements</button><div class="button-row"><button type="submit" class="button primary">Save review</button></div></form>';
  const field=note.querySelector('textarea');
  field.value=value;
  note.querySelector('button[type=button]').onclick=()=>{
    const selected=segments.filter((_,i)=>checks[i].checked);
    if(!selected.length){status.textContent='Select at least one source first.';return;}
    field.value=selected.map(s=>s.speaker+': '+s.text).join('\n');
    status.textContent='';
    field.focus();
  };
  note.querySelector('form').onsubmit=event=>{
    event.preventDefault();
    const value=field.value.trim();
    if(!value){status.textContent='Write a note before saving.';return;}
    sessionStorage.setItem(key,value);
    saved(value);
    status.textContent='Sample note saved in this tab.';
  };
}
function saved(value){
  note.innerHTML='<p class="saved-review-note"></p><button type="button" class="button secondary">Edit</button>';
  note.querySelector('p').textContent=value;
  note.querySelector('button').onclick=()=>{editor(value);note.querySelector('textarea').focus();};
}
const existing=sessionStorage.getItem(key);
if(existing) saved(existing); else editor();
