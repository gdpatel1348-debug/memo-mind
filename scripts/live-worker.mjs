
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function createLiveWorker(python, script, model, voice) {
  let child, starting, pending;
  function reset(error, source) {
    if (source !== child) return;
    const active = pending;
    pending = null;
    child = null;
    starting = null;
    source.kill();
    active?.reject(error);
  }
  function warm() {
    if (starting) return starting;
    const source = spawn(python, [script, model, voice], {
      windowsHide:true, stdio:['pipe','pipe','ignore'],
      env:{...process.env,HF_HUB_OFFLINE:'1',OMP_NUM_THREADS:'2'}
    });
    child = source;
    starting = new Promise((resolve,reject)=>{
      const timeout = setTimeout(()=>{const error=new Error('Local caption engine timed out.');reject(error);reset(error,source);},30000);
      const lines = createInterface({input:source.stdout});
      const failed = () => {
        const error=new Error('Local caption engine stopped.');
        clearTimeout(timeout);
        reject(error);
        reset(error,source);
      };
      source.stdin.on('error',failed);
      source.once('error',failed);
      source.once('exit',failed);
      lines.on('line',line=>{
        if (child!==source) return;
        let result;
        try {result=JSON.parse(line);} catch {failed();return;}
        if (result.ready) {clearTimeout(timeout);resolve(source);return;}
        const active=pending;
        pending=null;
        if(result.error) active?.reject(new Error(result.error));
        else active?.resolve(result);
      });
    });
    return starting;
  }
  return {
    warm,
    async decode(audio,languages,profile) {
      const source=await warm();
      if(pending) throw new Error('The caption engine is busy.');
      return new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reset(new Error('Caption window timed out.'),source),18000);
        pending={resolve(value){clearTimeout(timeout);resolve(value);},reject(error){clearTimeout(timeout);reject(error);}};
        source.stdin.write(JSON.stringify({audio:audio.toString('base64'),languages,profile})+'\n');
      });
    }
  };
}
