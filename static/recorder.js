// Records from the microphone to a 16 kHz mono WAV held in memory.
// The microphone opens only in record() and is released before it returns.

export class MicError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const RATE = 16000;

function explain(err) {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return new MicError("denied", "The microphone is blocked.");
    case "NotFoundError":
      return new MicError("missing", "No microphone was found. Plug one in or turn it on, then try again.");
    case "NotReadableError":
      return new MicError("busy", "Another app is using the microphone. Close it, then try again.");
    default:
      return new MicError("other", "The microphone couldn't be started. Reload the page and try again.");
  }
}

export async function record({ seconds, onLevel, onStart, signal }) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MicError("insecure", "Browsers only allow the microphone on a secure address. Open this page with a link that starts with https://.");
  }
  // An iPhone that's set up for playing music refuses the microphone, whatever the person allowed.
  // So ask for sound both ways first, and hand it back when the recording ends.
  const session = (type) => { if (navigator.audioSession) try { navigator.audioSession.type = type; } catch { /* older phones decide by themselves */ } };
  session("play-and-record");
  // Created right away because iPhones require it to happen inside the tap.
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  let stream;
  try {
    ctx.resume();
    try {
      stream = await openMicrophone();
    } catch (err) { throw explain(err); }
    if (signal.aborted) return null;
    const source = ctx.createMediaStreamSource(stream);
    const node = await tap(ctx);
    source.connect(node).connect(ctx.destination); // outputs silence; keeps the graph running
    const samples = await collect(node, stream, ctx.sampleRate, seconds, onLevel, onStart, signal);
    return samples && encodeWav(await resample(samples, ctx.sampleRate));
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
    session("auto");
  }
}

async function openMicrophone() {
  const ask = () => navigator.mediaDevices.getUserMedia({
    // Call-quality filters treat music as background noise, so turn them off.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const asked = performance.now();
  try { return await ask(); } catch (err) {
    // Refused faster than anyone can press a button: on an iPhone the sound may still have been switching over.
    if (!navigator.audioSession || err.name !== "NotAllowedError" || performance.now() - asked > 400) throw err;
    await new Promise((r) => setTimeout(r, 300));
    return ask();
  }
}

// Hands over blocks of samples through node.port.onmessage.
async function tap(ctx) {
  try {
    await ctx.audioWorklet.addModule("worklet.js");
    return new AudioWorkletNode(ctx, "tap", { numberOfOutputs: 1 });
  } catch { // older browsers
    const node = ctx.createScriptProcessor(2048, 1, 1);
    node.port = { onmessage: null };
    node.onaudioprocess = (e) => node.port.onmessage?.({ data: e.inputBuffer.getChannelData(0).slice() });
    return node;
  }
}

function collect(node, stream, rate, seconds, onLevel, onStart, signal) {
  return new Promise((resolve, reject) => {
    const want = Math.round(seconds * rate);
    const out = new Float32Array(want);
    let have = 0, timer;
    const finish = (fn, value) => { clearTimeout(timer); node.port.onmessage = null; fn(value); };
    const stalled = () => finish(reject, new MicError("stalled", "The microphone stopped sending sound. Try again."));
    timer = setTimeout(stalled, (seconds + 6) * 1000);
    stream.getAudioTracks()[0].addEventListener("ended", stalled);
    signal.addEventListener("abort", () => finish(resolve, null), { once: true });
    if (signal.aborted) return finish(resolve, null);
    node.port.onmessage = ({ data }) => {
      if (!have) onStart();
      const part = data.subarray(0, want - have);
      out.set(part, have);
      have += part.length;
      let sum = 0;
      for (const v of data) sum += v * v;
      onLevel(Math.sqrt(sum / data.length), seconds - have / rate);
      if (have >= want) finish(resolve, out);
    };
  });
}

async function resample(samples, rate) {
  if (rate === RATE) return samples;
  const offline = new OfflineAudioContext(1, Math.round((samples.length * RATE) / rate), RATE);
  const buffer = offline.createBuffer(1, samples.length, rate);
  buffer.copyToChannel(samples, 0);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start();
  return (await offline.startRendering()).getChannelData(0);
}

function encodeWav(samples) {
  // Quiet phone microphones get a lift, but near-silence is left as it is.
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0.01 ? Math.min(20, 0.9 / peak) : 1;
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v * gain)) * 32767, true));
  return new Blob([view], { type: "audio/wav" });
}
