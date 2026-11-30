import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function createSpeechProcessor({models, python, script, speechModel, voiceModel}) {
  function fail(code,message) {
    throw Object.assign(new Error(message),{code});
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
      const args=[script,operation,voiceModel,model,...files];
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
  return {speech, speechReady};
}
