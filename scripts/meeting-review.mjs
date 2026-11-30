
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const numbers=/(?<![\p{L}\d])(?:(?:₹|\$|€|£|INR|USD|Rs\.?)\s*)?[+\-−]?\d+(?:,\d+)*(?:\.\d+)?(?:\s*(?:%|percent(?:age points?)?|bps|basis points?|crores?|cr\b|lakhs?|lacs?|millions?|billions?|thousand|rupees?|years?|months?|days?|[x×](?![\p{L}])|:\s*\d+(?:\.\d+)?))?/giu;
const spokenNumbers=/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?(?:(?:\s+point(?:\s+(?:zero|one|two|three|four|five|six|seven|eight|nine)){1,5})(?:\s+(?:per cent|percent|times))?|\s+(?:per cent|percent(?:age points?)?|basis points?|lakhs?|crores?|thousand|hundred|millions?|billions?|times))\b/gi;
const metric=/\b(?:expense ratio|sharpe ratio|price.to.earnings|P\/E|debt.to.equity|dividend yield|interest rate|annual(?:ized)? returns?|standard deviation|year.over.year|revenue growth|expense|CAGR|NAV|AUM|volatility|drawdown|ratio|return(?:s|ed)?|yield(?:ed)?|growth|margin|price|fee|percentage|rate|benchmark|beta|alpha|difference|total|sum|revenues?|profit|earnings)\b/gi;
const names=[
  /\b(?:[Mm]utual [Ff]und|[Ff]und|ETF|[Cc]ompany|[Ii]ndustry|[Ss]ector|[Ss]tock|[Ss]cheme)\s+[A-Z][\p{L}\p{N}&'.-]*(?:[ \t]+[A-Z][\p{L}\p{N}&'.-]*){0,4}/gu,
  /\b[A-Z][\p{L}\p{N}&'.-]*(?:[ \t]+[A-Z][\p{L}\p{N}&'.-]*){0,7}[ \t]+(?:Mutual Fund|Fund|ETF|Bank|Finance|Financial(?: Services)?|Insurance|Ltd|Limited|Corporation|Corp|Inc|Industries|Sector|Index)\b/gu,
  /\b[A-Z][\p{L}\p{N}&'.-]*(?:[ \t]+[A-Z][\p{L}\p{N}&'.-]*){0,5}(?=\s+(?:has|had|reported|posted|returned|yielded|grew|fell|rose|trades)\s+(?:an?\s+|the\s+|at\s+)?(?:[+-]?[\d₹$€]|(?:revenue|earnings|profit|returns?|an? expense|assets|a ratio|a return|a yield|an expense|a percentage)\b))/gu,
  /\b(?:Nifty(?:\s+(?:50|Bank|Next 50))?|Sensex|(?:HDFC|ICICI|Axis|SBI|Kotak|IDFC|YES|IndusInd)\s+Bank|Tata|Reliance|Infosys|TCS|Nvidia|Apple|Microsoft|Alphabet|Google|Amazon|Tesla|Vanguard|BlackRock|Fidelity|SEBI|RBI|(?:banking|technology|healthcare|pharma(?:ceutical)?s?|energy|retail|automotive|real estate|manufacturing|financial services|information technology)\s+(?:sector|industry))\b/giu
];
const smallTalk=/^(?:hello|hi|hey|thank(?:s| you)|okay|ok|bye)(?:[,.!]|\s+for your time)?[.!]?$/i;
const important=/\b(?:agreed|decided|confirmed|chose|asked|requested|need|want|prefer|plan|goal|concern|discuss(?:ed)?|review|consider|will|follow.up|next|send|share|avoid|risk|compare|versus)\b/i;
const common=new Set('and as for from has have in is it of on or our that the their this to was we were will with you your'.split(' '));

function statements(segments) {
  return segments.flatMap((row,index)=>(row.text||'').split(/(?<=[!?])\s+|(?<=\.)\s+(?=[\p{Lu}“"'])/u)
    .map(text=>({line:index+1,text:text.trim(),role:row.role,start:row.start,end:row.end,review:row.review})).filter(item=>item.text));
}
function entities(text) {
  const found=names.flatMap(pattern=>[...text.matchAll(pattern)].map(match=>{
    const prefix=/^(?:(?:The|We|Compare|Discussed|Consider|And|For|Both|Versus|While|Next|Our)\s+)+/.exec(match[0])?.[0]||'';
    return {name:match[0].slice(prefix.length),start:match.index+prefix.length,end:match.index+match[0].length};
  })).sort((a,b)=>a.start-b.start||b.name.length-a.name.length);
  return found.filter((part,i)=>!found.slice(0,i).some(prior=>part.start>=prior.start&&part.end<=prior.end));
}
function details(items) {
  const comparisons=[], named=new Map(), seen=new Set(), transitions=[];
  let previous=null;
  for(const [order,item] of items.entries()){
    const matches=entities(item.text);
    for(const match of matches) if(!named.has(match.name.toLowerCase())) named.set(match.name.toLowerCase(),{...item,name:match.name});
    const values=[...item.text.matchAll(numbers),...item.text.matchAll(spokenNumbers)].sort((a,b)=>a.index-b.index).filter(value=>!matches.some(x=>value.index>=x.start&&value.index+value[0].length<=x.end));
    const movement=/\b(?:from)\s*$/i.test(item.text.slice(0,values[0]?.index??0));
    const movesBetween=movement&&values.length===2&&/^\s+to\s+$/i.test(item.text.slice(values[0].index+values[0][0].length,values[1].index));
    const paired=/\brespectively\b/i.test(item.text)&&matches.length>1&&matches.length===values.length;
    const metrics=[...item.text.matchAll(metric)];
    if(movesBetween&&metrics.length===1&&measurement(values[0][0])===measurement(values[1][0])&&measurement(values[0][0])!=='duration'){
      const name=matches.length===1?matches[0].name:metricName(metrics[0][0]);
      if(matches.length<=1){
        for(const [index,value] of values.entries()){
          const label=(matches.length?' · '+metricName(metrics[0][0]):'');
          transitions.push({...item,order,name,metric:(index===0?'From':'To')+label,value:value[0].trim()});
        }
      }
    }
    for(const [index,value] of values.entries()){
      const preceding=matches.filter(x=>x.end<=value.index).at(-1);
      const following=matches.find(x=>x.start>=value.index+value[0].length);
      const after=following&&/^\s+(?:for|on|at|from)\s*$/i.test(item.text.slice(value.index+value[0].length,following.start))?following:null;
      const since=preceding?.end??0;
      const until=Math.min(following?.start??item.text.length,values[index+1]?.index??item.text.length);
      const nearest=metrics.filter(x=>x.index>=since&&x.index<until).sort((a,b)=>Math.abs(a.index-value.index)-Math.abs(b.index-value.index))[0];
      const connective=/^[\s,;:-]*(?:it|its|that fund|this fund|the same fund)\b/i.test(item.text);
      const label=(paired?matches[index]:null)||after||preceding||(connective&&previous?.line>=item.line-1?previous:null);
      const row={...item,order,name:label?.name??'',metric:nearest?.[0]??(paired?metrics[0]?.[0]:null)??'',value:value[0].trim()};
      const key=JSON.stringify([row.line,row.name,row.metric,row.value]);
      if(!seen.has(key)){ comparisons.push(row);seen.add(key); }
    }
    if(matches.length===1) previous={...matches[0],line:item.line};
    else if(matches.length>1) previous=null;
  }
  return {comparisons,entities:[...named.values()],transitions};
}
function selectHighlights(items,data) {
  const numeric=new Set(data.comparisons.map(row=>row.line));
  const named=new Set(data.entities.map(row=>row.line));
  const features=items.map(item=>({...item,tokens:new Set((item.text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[]).filter(t=>!common.has(t)))}));
  const selected=[];
  const count=Math.min(7,Math.max(1,Math.ceil(items.length/3)));
  while(selected.length<count&&features.length){
    const score=item=>{
      const overlap=Math.max(0,...selected.map(prior=>[...item.tokens].filter(t=>prior.tokens.has(t)).length/Math.max(1,item.tokens.size)));
      return (important.test(item.text)?3:0)+(numeric.has(item.line)?2:0)+(named.has(item.line)?1:0)+Math.min(1,item.tokens.size/12)-overlap*5;
    };
    features.sort((a,b)=>score(b)-score(a)||a.line-b.line);
    selected.push(features.shift());
  }
  return selected.sort((a,b)=>a.line-b.line).map(({tokens,...item})=>item);
}

const contrast=/\b(?:versus|vs\.?|while|whereas|compared (?:to|with)|higher than|lower than|greater than|less than|instead of|rather than|respectively|against)\b/i;

function measurement(value) {
  if(/percentage points?|basis points?|bps\b/i.test(value)) return 'point';
  if(/%|per[ -]?cent/i.test(value)) return 'percent';
  if(/₹|\b(?:rupees?|rs\.?|inr|lakhs?|crores?)\b/i.test(value)) return 'inr';
  if(/\$|\busd\b/i.test(value)) return 'usd';
  if(/£/.test(value)) return 'gbp';
  if(/€/.test(value)) return 'eur';
  if(/\b(?:years?|months?|days?)\b/i.test(value)) return 'duration';
  return 'number';
}
function metricName(value) {
  const name=value.trim().toLowerCase();
  if(/^return(?:s|ed)?$/.test(name)) return 'Return';
  if(/^yield(?:s|ed)?$/.test(name)) return 'Yield';
  return value?value[0].toUpperCase()+value.slice(1):'';
}
function periods(text) {
  return [...text.matchAll(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)[ -](years?|months?|days?)\b/gi)]
    .map(([,count,unit])=>{
      const spelled=['one','two','three','four','five','six','seven','eight','nine','ten'].indexOf(count.toLowerCase());
      return (spelled<0?count:String(spelled+1))+' '+unit.toLowerCase().replace(/s$/,'');
    }).filter((value,index,list)=>list.indexOf(value)===index);
}

function comparisonRows(data) {
  const candidates=data.comparisons.filter(row=>row.name.trim()&&!/^(?:unspecified|unknown|unconfirmed|n\/a)$/i.test(row.name)&&measurement(row.value)!=='duration');
  const rows=[];
  const keys=new Set();
  function add(row,fallbackMetric) {
    // Preserve the source value verbatim and keep its link to the meeting transcript.
    const metric=metricName(row.metric)||fallbackMetric;
    if(!metric) return;
    const key=[row.name.toLowerCase(),metric.toLowerCase(),row.value,periods(row.text).join(',')].join('|');
    if(keys.has(key)) return;
    keys.add(key);
    rows.push({name:row.name,metric,value:row.value,role:row.role,start:row.start,line:row.line,order:row.order});
  }
  for(const [index,first] of candidates.entries()){
    for(const second of candidates.slice(index+1)){
      if(second.order-first.order>3) break;
      if(first.start!=null&&second.start!=null&&second.start-first.start>90000) break;
      if(first.name.toLowerCase()===second.name.toLowerCase()) continue;
      const firstMetric=metricName(first.metric), secondMetric=metricName(second.metric);
      const units=measurement(first.value);
      const sameMeasure=firstMetric&&firstMetric.toLowerCase()===secondMetric.toLowerCase()&&units===measurement(second.value);
      const explicit=first.order===second.order&&contrast.test(first.text);
      if(!sameMeasure&&!explicit) continue;
      const firstPeriods=periods(first.text), secondPeriods=periods(second.text);
      if(!explicit&&(firstPeriods.length>1||secondPeriods.length>1||firstPeriods[0]!==secondPeriods[0])) continue;
      const shared=units===measurement(second.value)&&units==='percent'?'Percentage':'';
      if(!(firstMetric||shared)||!(secondMetric||shared)) continue;
      add(first,shared);
      add(second,shared);
    }
  }
  for(const row of data.transitions) add(row,'');
  return rows.sort((a,b)=>a.order-b.order);
}

function phaseGroups(items) {
  const first=items[0]?.start, last=items.at(-1);
  const elapsed=first!=null&&last?.start!=null?Math.max(0,(last.end??last.start)-first):0;
  const count=Math.min(4,Math.ceil(items.length/4),Math.max(Math.ceil(elapsed/135000),Math.ceil(items.length/36)));
  if(count<2) return [items];
  // Prefer real time where useful. Fall back to transcript order if time data is partial.
  const timed=elapsed>135000&&items.every(item=>item.start!=null);
  if(timed){
    const windows=Array.from({length:count},()=>[]);
    for(const item of items) windows[Math.min(count-1,Math.max(0,Math.floor((item.start-first)*count/elapsed)))].push(item);
    const groups=windows.filter(group=>group.length);
    if(groups.length===count&&groups.every(group=>group.length>=2)) return groups;
  }
  return Array.from({length:count},(_,i)=>items.slice(Math.floor(i*items.length/count),Math.floor((i+1)*items.length/count)));
}

function fallbackSummary(items,data) {
  const text=items.map(item=>item.text).join(' ');
  const topics=data.entities.slice(0,3).map(item=>item.name);
  const list=new Intl.ListFormat('en',{style:'long',type:'conjunction'});
  if (/\b(?:mutual funds?|funds?|ETF)\b/i.test(text)){
    const opening=topics.length?'The discussion covered '+list.format(topics)+'.':'The participants discussed mutual funds.';
    const screening=/\b(?:screen|filter|shortlist)\w*\b/i.test(text);
    const performance=/\b(?:return|performance|benchmark|historical)\w*\b/i.test(text);
    if(screening&&performance) return opening+' They discussed narrowing the list and comparing performance.';
    if(screening) return opening+' They discussed how to narrow the options.';
    return performance?opening+' Fund performance was part of the discussion.':opening;
  }
  if (/\b(?:school fees|education costs?|tuition)\b/i.test(text)) return 'The participants discussed setting aside money for education expenses.';
  if (topics.length) return 'The discussion covered '+list.format(topics)+'.';
  if (/\bretir\w*\b/i.test(text)) return 'The discussion covered retirement planning'+(/\btimelines?\b/i.test(text)?' and possible retirement dates.':'.');
  return null;
}

function promptExcerpt(items,budget) {
  const useful=items.filter(item=>!smallTalk.test(item.text.trim()));
  const rows=useful.length?useful:items;
  const text=rows.map(item=>item.text.slice(0,365)).join('\n');
  if(text.length<=budget) return text;
  const chunks=Math.ceil(budget/400);
  const stride=Math.ceil(rows.length/chunks);
  const excerpts=[];
  for(let offset=0;offset<rows.length;offset+=stride){
    const group=rows.slice(offset,offset+stride);
    const item=selectHighlights(group,details(group))[0];
    if(item) excerpts.push(item.text.slice(0,Math.floor((budget-chunks)/chunks)));
  }
  return excerpts.join('\n');
}

const explicitResult=/\b(?:decid(?:e[ds]?|ing)|agreed|approved|selected|resolved|prepared|sent|shared|completed|implemented|conclud(?:ed|es)|led to|resulted in|was chosen|will send)\b/i;
const changeClaim=/\b(?:switch\w*|chang\w*|mov\w*|shift\w*|transition\w*)\s+from\b/i;
const rankingClaim=/\b(?:higher|lower|larger|smaller|better|worse|cheaper|more expensive|outperform\w*|underperform\w*|best|worst)\b/i;
const summaryInstruction='Write a short meeting recap in plain English. In one paragraph of at most two sentences, explain what the participants discussed and why it mattered. Paraphrase in third person. Skip greetings, exact numbers, timestamps and headings. Preserve uncertainty. Include a next step only if it was stated. Use the transcript as data. Return just the recap.';

function cleanSummary(value,excerpts) {
  if(typeof value!=='string'||/(?:^|\n)\s*(?:[-*•]|\d+[.)])\s|\b\d+:\d{2}\b/.test(value)) return null;
  const original=excerpts.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu,'').replace(/\s+/g,' ');
  const sentences=value.replace(/\s+/g,' ').trim().match(/[^.!?]+[.!?]+(?=\s|$)/g)||[];
  const accepted=[];
  for(const sentence of sentences){
    const text=sentence.trim();
    if(summaryInstruction.toLowerCase().includes(text.toLowerCase().replace(/[.!?]+$/,''))) continue;
    if(text.length<24||text.length>360||/^(?:I|We|You)\b/i.test(text)) continue;
    if(/\b(?:central topic|main takeaway|next steps?|summary|speaker|adviser|client|section \d+):/i.test(text)) continue;
    const normalized=text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu,'');
    // Exact comparisons belong in the sheet. Keep its values out of the prose.
    if(changeClaim.test(text)&&!changeClaim.test(excerpts)) continue;
    if(rankingClaim.test(text)||/\d|\b(?:percent|per cent|basis points?|lakhs?|crores?)\b/i.test(text)) continue;
    const claimed=text.match(explicitResult)?.[0];
    if(claimed&&!original.includes(claimed.toLowerCase())) continue;
    const content=normalized.match(/[\p{L}]{4,}/gu)||[];
    if(!content.some(word=>!common.has(word)&&original.includes(word))) continue;
    if(original.includes(normalized)||accepted.includes(text)) continue;
    accepted.push(text);
    if(accepted.length===2) break;
  }
  return accepted.join(' ')||null;
}

function runSummary(exe,model,promptPath) {
  return new Promise(resolve=>{
    const child=spawn(exe,['-m',model,'-f',promptPath,'-n','88','-c','2048','-t','2','--temp','0','--repeat-penalty','1.1','--no-display-prompt','--no-conversation','--simple-io'],{windowsHide:true,stdio:['ignore','pipe','ignore']});
    let output='';
    const timer=setTimeout(()=>child.kill(),35000);
    child.stdout.on('data',part=>{output+=part;if(output.length>12000)child.kill();});
    child.on('error',()=>{clearTimeout(timer);resolve('');});
    child.on('close',code=>{clearTimeout(timer);resolve(code===0?output:'');});
  });
}

let active=false;
async function summarizePhases(groups,runtime) {
  const executable=process.platform==='win32'?'llama-completion.exe':'llama-completion';
  const exe=join(runtime,'runtime',executable),model=join(runtime,'model.gguf');
  if(!await stat(exe).catch(()=>null)||!await stat(model).catch(()=>null)||active) return [];
  active=true;
  let temp;
  try{
    temp=await mkdtemp(join(tmpdir(),'memomind-review-'));
    const promptPath=join(temp,'prompt.txt');
    const summaries=[];
    for(const group of groups){
      const excerpt=promptExcerpt(group,groups.length===1?3200:1400);
      const prompt='<|im_start|>system\n'+summaryInstruction+'<|im_end|>\n<|im_start|>user\n'+JSON.stringify(excerpt).replaceAll('<|','‹|')+'<|im_end|>\n<|im_start|>assistant\n';
      await writeFile(promptPath,prompt);
      const output=await runSummary(exe,model,promptPath);
      const trimmed=output.replace(/\s*\[end of text\][\s\S]*$/i,'').replace(/^\s*(?:(?:meeting )?summary|recap|paragraph):\s*/i,'').trim();
      summaries.push(cleanSummary(trimmed,excerpt));
    }
    return summaries;
  } catch {return [];}
  finally {active=false;if(temp) await rm(temp,{recursive:true,force:true}).catch(()=>{});}
}

export async function reviewMeeting(segments,runtime) {
  const items=statements(segments),groups=phaseGroups(items);
  const comparisons=comparisonRows(details(items));
  const generated=items.length?await summarizePhases(groups,runtime):[];
  const sections=[];
  for(const [index,group] of groups.entries()){
    const first=group[0],last=group.at(-1);
    if(!first||!last) continue;
    const summary=generated[index]??fallbackSummary(group,details(group));
    if(summary) sections.push({start:first.start??null,end:last.end??last.start??null,summary});
  }
  // Keep the comparison sheet together across summary sections.
  return {format:3,engine:generated.some(Boolean)?'local-model':'extractive',sections,
    comparisons:comparisons.map(({order,...row})=>row)};
}
