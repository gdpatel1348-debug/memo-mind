
class MeetingPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Int16Array(3200);
    this.position = 0;
    this.recording = false;
    this.port.onmessage = ({data}) => {
      if (data === 'resume') this.recording = true;
      if (data === 'pause') this.recording = false;
      if (data === 'finish') {
        this.recording = false;
        this.flush();
        this.port.postMessage('finished');
      }
    };
  }
  flush() {
    if (!this.position) return;
    const block = this.position === this.block.length ? this.block : this.block.slice(0,this.position);
    this.port.postMessage(block,[block.buffer]);
    this.block = new Int16Array(3200);
    this.position = 0;
  }
  process(inputs) {
    if (!this.recording) return true;
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let index=0;index<channels[0].length;index++) {
      let value=0;
      for(const channel of channels) value+=channel[index];
      this.block[this.position++]=Math.round(Math.max(-1,Math.min(1,value/channels.length))*32767);
      if(this.position===this.block.length) this.flush();
    }
    return true;
  }
}
registerProcessor('meeting-pcm',MeetingPcm);
