// Passes microphone samples to the page in blocks of about 40 ms.
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(2048); this.at = 0; }
  process([input]) {
    const mic = input[0];
    if (!mic) return true;
    for (const v of mic) {
      this.block[this.at++] = v;
      if (this.at === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(2048);
        this.at = 0;
      }
    }
    return true;
  }
}
registerProcessor("tap", Tap);
