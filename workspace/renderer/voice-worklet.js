// The microphone's sound, in frames of 100 ms, handed to the page (H6). It runs
// in the audio thread and does nothing else: no sound is kept or sent here.
class Frames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 10);
    this.buffer = new Float32Array(this.size);
    this.at = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (let i = 0; i < channel.length; i += 1) {
        this.buffer[this.at++] = channel[i];
        if (this.at === this.size) {
          this.port.postMessage(this.buffer);
          this.buffer = new Float32Array(this.size);
          this.at = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("hermesona-frames", Frames);
