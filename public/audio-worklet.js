// Runs on the audio thread. The AudioContext runs at the provider's sample rate (24 kHz),
// so samples only need converting between Float32 and 16-bit PCM.

const MIC_CHUNK_SAMPLES = 2400; // 100 ms per message to the server

class MicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(MIC_CHUNK_SAMPLES);
    this.length = 0;
  }

  process(inputs) {
    const channel = inputs[0][0];
    if (!channel) return true;
    for (const sample of channel) {
      const clamped = Math.max(-1, Math.min(1, sample));
      this.buffer[this.length++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      if (this.length === MIC_CHUNK_SAMPLES) {
        this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
        this.buffer = new Int16Array(MIC_CHUNK_SAMPLES);
        this.length = 0;
      }
    }
    return true;
  }
}

// The agent's audio arrives in uneven bursts (more so through Cloudflare). Played on arrival, a
// late chunk leaves a gap that sounds distorted. So after silence the speaker waits until
// START_MS of audio is queued, or START_MS has passed (for a short last piece), then plays.
const START_MS = 150;

class Speaker extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = []; // Float32Array chunks waiting to play
    this.offset = 0; // position inside queue[0]
    this.playing = false;
    this.waitingSince = null; // currentTime when audio arrived while not playing
    this.port.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const pcm = new Int16Array(event.data);
        this.queue.push(Float32Array.from(pcm, (s) => s / 0x8000));
        if (!this.playing && this.waitingSince === null) this.waitingSince = currentTime;
        return;
      }
      if (event.data.type === 'clear') {
        const queued = this.queuedSamples();
        this.queue = [];
        this.offset = 0;
        this.playing = false;
        this.waitingSince = null;
        this.port.postMessage({ type: 'cleared', droppedMs: (queued / sampleRate) * 1000 });
      }
    };
  }

  queuedSamples() {
    return this.queue.reduce((sum, chunk) => sum + chunk.length, 0) - this.offset;
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!this.playing) {
      const waitedMs = this.waitingSince === null ? 0 : (currentTime - this.waitingSince) * 1000;
      const queuedMs = (this.queuedSamples() / sampleRate) * 1000;
      if (this.waitingSince === null || (queuedMs < START_MS && waitedMs < START_MS)) {
        out.fill(0);
        return true;
      }
      this.playing = true;
      this.waitingSince = null;
    }
    for (let i = 0; i < out.length; i++) {
      const chunk = this.queue[0];
      if (!chunk) {
        out[i] = 0;
        continue;
      }
      out[i] = chunk[this.offset++];
      if (this.offset === chunk.length) {
        this.queue.shift();
        this.offset = 0;
        if (this.queue.length === 0) {
          this.playing = false;
          this.port.postMessage({ type: 'drained' });
        }
      }
    }
    return true;
  }
}

registerProcessor('mic-capture', MicCapture);
registerProcessor('speaker', Speaker);
