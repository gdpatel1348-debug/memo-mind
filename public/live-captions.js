
export async function openCaptions(stream, {receipt,languages,onCaption,onDelay}) {
  const context=new AudioContext({sampleRate:16000});
  let source,node,parts=[],count=0,offset=0,quiet=0,speech=false,closed=false,failed=false,pending=0;
  const controller=new AbortController();
  let tail=Promise.resolve();
  let finishResolve;
  try {
    if(context.sampleRate!==16000) throw new Error('Live captions need 16 kHz audio.');
    await context.audioWorklet.addModule('/pcm-worklet.js');
    await context.resume();
    source=context.createMediaStreamSource(stream);
    node=new AudioWorkletNode(context,'meeting-pcm');
    source.connect(node);
    node.connect(context.destination);
  } catch(error) {
    await context.close();
    throw error;
  }

  function cleanup() {
    source.disconnect();
    node.disconnect();
    void context.close().catch(()=>{});
  }
  function send() {
    if(!count||failed||closed) return;
    const pcm=new Int16Array(count);
    let position=0;
    for(const part of parts){pcm.set(part,position);position+=part.length;}
    const first=offset;
    offset+=count;
    parts=[];count=0;quiet=0;speech=false;
    if(pending>=8) {failed=true;onDelay();return;}
    pending++;
    tail=tail.then(async()=>{
      if(failed||closed) return;
      const params=new URLSearchParams({receipt,languages,start:String(first)});
      const result=await fetch('/api/v1/live-caption?'+params,{
        method:'POST',body:pcm.buffer,headers:{'content-type':'application/octet-stream'},signal:controller.signal
      });
      if(!result.ok) throw new Error('Live captions paused.');
      let response=await result.json();
      if(result.status===202){
        const deadline=Date.now()+28000;
        while(response.pending||!response.segments){
          if(closed||Date.now()>=deadline) throw new Error('Live captions timed out.');
          await new Promise(resolve=>setTimeout(resolve,400));
          const state=await fetch('/api/v1/speech-jobs/'+response.id,{signal:controller.signal});
          if(!state.ok) throw new Error('Live captions paused.');
          response=await state.json();
        }
      }
      const {segments}=response;
      if(!closed) onCaption(segments);
    }).catch(()=>{if(!closed){failed=true;onDelay();}}).finally(()=>pending--);
  }
  node.port.onmessage=({data})=>{
    if(data==='finished'){send();finishResolve?.();return;}
    if(closed||failed) return;
    let power=0;
    for(const value of data) power+=(value/32768)**2;
    if(Math.sqrt(power/data.length)>.006){speech=true;quiet=0;}else quiet+=data.length;
    parts.push(data);count+=data.length;
    const replyCaughtUp=pending<2;
    if(count>=7*16000||(replyCaughtUp&&speech&&count>=2.2*16000&&quiet>=.4*16000)) send();
  };
  return {
    resume(){node.port.postMessage('resume');},
    pause(){node.port.postMessage('pause');},
    async finish() {
      if(closed) return null;
      let timeout;
      try{
        const done=new Promise(resolve=>{finishResolve=resolve;});
        node.port.postMessage('finish');
        const delivered=await Promise.race([done.then(()=>true),new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),900);})]);
        clearTimeout(timeout);
        cleanup();
        if(!delivered||failed) return null;
        const completed=await Promise.race([tail.then(()=>true),new Promise(resolve=>{timeout=setTimeout(()=>resolve(false),24000);})]);
        return completed&&!failed&&offset?offset:null;
      } finally {
        clearTimeout(timeout);closed=true;controller.abort();
      }
    },
    cancel(){if(!closed){closed=true;controller.abort();cleanup();finishResolve?.();}}
  };
}
