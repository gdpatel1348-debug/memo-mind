
export function speechRanges(spans,duration) {
  const groups=[];
  for(const [start,end] of spans) {
    const range=[Math.max(0,start/1000-.28), Math.min(duration,end/1000+.28)];
    if(range[1]<=range[0]) continue;
    const last=groups.at(-1);
    if(last&&range[0]-last[1]<1.1) last[1]=Math.max(last[1],range[1]);
    else groups.push(range);
  }
  return groups;
}

export async function downloadSpeechAudio(url,spans,name) {
  const response=await fetch(url);
  if(!response.ok) throw new Error('Could not open the recording.');
  const context=new AudioContext({sampleRate:16000});
  let audio;
  try {audio=await context.decodeAudioData(await response.arrayBuffer());}
  finally{await context.close();}
  const sampleRate=audio.sampleRate;
  const ranges=speechRanges(spans,audio.duration).map(([a,b])=>[Math.floor(a*sampleRate),Math.min(audio.length,Math.ceil(b*sampleRate))]);
  const length=ranges.reduce((sum,[a,b])=>sum+b-a,0);
  if(!length) throw new Error('No speech was detected in this recording.');
  const wav=new ArrayBuffer(44+length*2);
  const header=new DataView(wav);
  function char(offset,value){for(let index=0;index<value.length;index++) header.setUint8(offset+index,value.charCodeAt(index));}
  char(0,'RIFF');header.setUint32(4,wav.byteLength-8,true);char(8,'WAVE');char(12,'fmt ');
  header.setUint32(16,16,true);header.setUint16(20,1,true);header.setUint16(22,1,true);
  header.setUint32(24,sampleRate,true);header.setUint32(28,sampleRate*2,true);
  header.setUint16(32,2,true);header.setUint16(34,16,true);
  char(36,'data');header.setUint32(40,length*2,true);
  const channels=Array.from({length:audio.numberOfChannels},(_,index)=>audio.getChannelData(index));
  let position=44;
  for(const [start,end] of ranges){
    for(let index=start;index<end;index++){
      let sample=0;
      for(const channel of channels) sample+=channel[index];
      header.setInt16(position,Math.round(Math.max(-1,Math.min(1,sample/channels.length))*32767),true);
      position+=2;
    }
  }
  const blob=URL.createObjectURL(new Blob([wav],{type:'audio/wav'}));
  const anchor=document.createElement('a');
  anchor.href=blob;anchor.download=name.replace(/[^\p{L}\p{N} _-]/gu,'').trim().slice(0,80)+'-speech.wav';
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(blob),30000);
}
