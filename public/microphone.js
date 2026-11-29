
export function meetingInput(deviceId,boost=false) {
  return {
    deviceId:deviceId ? {exact:deviceId} : undefined,
    echoCancellation:false,
    noiseSuppression:false,
    autoGainControl:boost
  };
}

export async function monitorMicrophone(stream, onLevel) {
  const context=new AudioContext();
  try {
    await context.resume();
    const analyser=context.createAnalyser();
    analyser.fftSize=1024;
    const source=context.createMediaStreamSource(stream);
    source.connect(analyser);
    const frames=new Float32Array(analyser.fftSize);
    let history=new Array(24).fill(0);
    let lastVoice=performance.now();
    const timer=setInterval(()=>{
      analyser.getFloatTimeDomainData(frames);
      let power=0,peak=0;
      for(const value of frames){power+=value*value;peak=Math.max(peak,Math.abs(value));}
      const rms=Math.sqrt(power/frames.length);
      const db=rms>0?20*Math.log10(rms):-100;
      if(db>=-49) lastVoice=performance.now();
      const meter=Math.max(0,Math.min(1,(db+58)/51));
      history=[...history.slice(1),meter];
      onLevel({history,meter,quiet:performance.now()-lastVoice>2800,clipping:peak>.985});
    },80);
    return ()=>{
      clearInterval(timer);
      source.disconnect();
      analyser.disconnect();
      void context.close().catch(()=>{});
    };
  } catch(error) {
    void context.close().catch(()=>{});
    throw error;
  }
}

export async function listMicrophones(select) {
  if(!navigator.mediaDevices?.enumerateDevices) return;
  const selected=select.value;
  const devices=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='audioinput'&&d.deviceId&&d.deviceId!=='default'&&d.deviceId!=='communications');
  const options=[new Option('System default microphone','')];
  for(const [index,device] of devices.entries()) options.push(new Option(device.label||'Microphone '+(index+1),device.deviceId));
  select.replaceChildren(...options);
  if(options.some(option=>option.value===selected)) select.value=selected;
}

export function formatTime(ms) {
  const seconds=Math.floor(ms/1000);
  return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
}
