// Provider-neutral client: streams mic audio to the server, plays the agent's audio,
// and shows the conversation as captions next to the bubble. All provider logic lives on the server.

const SAMPLE_RATE = 24000; // Must match SAMPLE_RATE in src/voice/types.ts.

const bubbleEl = document.getElementById('bubble');
const iconEl = document.getElementById('icon');
const hintEl = document.getElementById('hint');
const convoEl = document.getElementById('convo');
const captionsEl = document.getElementById('captions');
const expandEl = document.getElementById('expand');
const minimizeEl = document.getElementById('minimize');
const controlsEl = document.getElementById('controls');
const pauseEl = document.getElementById('pause');
const muteEl = document.getElementById('mute');
const endIconEl = document.getElementById('end-icon');
const screenEl = document.getElementById('screen');
const emptyEl = document.getElementById('empty');

const svg = (path) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICONS = {
  mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  wave: svg('<path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 11v2"/>'),
  pencil: svg('<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>'),
  dots: svg('<path d="M6 12h.01M12 12h.01M18 12h.01"/>'),
  micOff: svg('<path d="M3 3l18 18M9 9v2a3 3 0 0 0 5.1 2.1M15 10V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.6 2.8M12 18v3"/>'),
  pause: svg('<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>'),
  play: svg('<path d="M7 4v16l13-8z"/>'),
  x: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  chevronDown: svg('<path d="M6 9l6 6 6-6"/>'),
};

const VISITED_KEY = 'crm-voice-agent-visited';

// idle | connecting | listening | speaking | working
const STATES = {
  idle: { icon: 'mic', label: 'Start talking' },
  connecting: { icon: 'dots', label: 'Connecting' },
  // No icon while listening: a mic here looked like the mute button.
  listening: { icon: null, label: 'Agent is listening' },
  speaking: { icon: 'wave', label: 'Agent is speaking' },
  working: { icon: 'pencil', label: 'Agent is working in the CRM' },
};

let state = 'idle';
let socket = null;
let ready = false; // The conversation runs and the CRM is on screen; mic audio may flow.
// The greeting has played. Until then the mic is held back: on speakers, the mic hears the greeting
// and the agent would take it for the user and cut itself off.
let greeted = false;
let serverReady = false; // The server's voice provider is connected and the CRM is on its start page.
let viewLoaded = false; // The live view's page has loaded in its (still hidden) frame.
let resizableScreen = false; // The server can resize the CRM's screen (Docker only).
let audioContext = null;
let mic = null;
let speaker = null;
let paused = false; // No mic audio is sent and the agent's audio is dropped.
let muted = false; // No mic audio is sent.

// Silence handling: after idleMs of quiet the agent checks in; after another idleMs it says it's pausing,
// and the conversation pauses once that line has played.
let idleMs = null; // Sent by the server in 'ready'.
let idleTimer = null;
let idleStage = null; // null | 'check_in' | 'pause': the last idle note sent since the user spoke.
let userSpeaking = false;

// The orb on the bubble: bright but calm while idle or paused, more fluid while a conversation
// runs, and livelier still while the agent speaks. Adapted from voice-orb-vibrant.html.
const orb = (() => {
  const part = (id) => document.getElementById(`vo-${id}`);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let target = 0; // 1 active, 0 inactive
  let level = 0; // 0 to 1: how strongly the agent is speaking
  let active = 0; // eases toward target
  let voice = 0; // eases toward level while active
  let phase = 0;
  let last = 0;

  function frame(ms) {
    const dt = last ? Math.min(0.05, (ms - last) / 1000) : 0;
    last = ms;
    active += (target - active) * (1 - Math.exp(-dt * 4));
    voice += (level * target - voice) * (1 - Math.exp(-dt * 8));
    phase += dt * (reducedMotion.matches ? 0 : 0.42 + active * 0.88 + voice * 0.8);
    const s = Math.sin(phase);
    const c = Math.cos(phase * 0.83);
    part('liquid1').setAttribute('d', `M-20 ${110 + s * 30} C50 ${65 + c * 65} 120 ${165 - s * 55} 260 ${100 + c * 45} L260 260 L-20 260Z`);
    part('liquid2').setAttribute('d', `M-20 ${170 + c * 25} C70 ${100 + s * 55} 150 ${195 - c * 50} 260 ${130 + s * 45} L260 260 L-20 260Z`);
    part('highlight').setAttribute('cx', 110 + s * 45);
    part('highlight').setAttribute('cy', 90 + c * 35);
    part('highlight2').setAttribute('cx', 130 - c * 45);
    part('dist').setAttribute('scale', 23 + active * 27 + voice * 12);
    part('halo').setAttribute('opacity', 0.24 + 0.025 * s + active * (0.15 + 0.045 * s) + voice * 0.12);
    part('shade').setAttribute('opacity', 0.025 - active * 0.025);
    const zoom = reducedMotion.matches ? 1 : 1 + (0.008 + active * 0.025) * Math.sin(phase * 1.8) + voice * 0.025;
    part('group').setAttribute('transform', `translate(120 120) scale(${zoom}) translate(-120 -120)`);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return {
    set(isActive, speaking) {
      target = isActive ? 1 : 0;
      level = speaking ? 1 : 0;
    },
  };
})();

function updateOrb() {
  orb.set(state !== 'idle' && !paused, state === 'speaking');
}

function setState(next) {
  state = next;
  const s = STATES[next];
  bubbleEl.dataset.state = next;
  bubbleEl.setAttribute('aria-label', next === 'idle' ? s.label : `End conversation (${s.label.toLowerCase()})`);
  iconEl.innerHTML = s.icon ? ICONS[s.icon] : '';
  updateOrb();
  const active = next !== 'idle';
  hintEl.hidden = active;
  controlsEl.classList.toggle('open', active);
  controlsEl.inert = !active;
  armIdleTimer();
}

// The timer runs only while the agent is listening and the user is not talking.
function armIdleTimer() {
  clearTimeout(idleTimer);
  if (!ready || paused || userSpeaking || state !== 'listening') return;
  idleTimer = setTimeout(onIdle, idleMs);
}

function onIdle() {
  if (idleStage === 'pause') {
    // The agent did not say its pause line; pause anyway.
    setPaused(true);
    return;
  }
  idleStage = idleStage === null ? 'check_in' : 'pause';
  socket.send(JSON.stringify({ type: 'idle', stage: idleStage }));
}

const SPEAKERS = { user: 'You', agent: 'Agent', error: 'Error' };

// The list keeps the whole conversation; collapsed, CSS shows only the last two exchanges.
// The speaker label shows in the full transcript.
function caption(kind, text) {
  const li = document.createElement('li');
  li.className = kind;
  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = SPEAKERS[kind];
  const line = document.createElement('span');
  line.className = 'text';
  line.textContent = text;
  li.append(who, line);
  captionsEl.append(li);
  if (convoEl.classList.contains('expanded')) captionsEl.scrollTop = captionsEl.scrollHeight;
  return li;
}

// The user's words appear a moment after they stop talking, once transcribed. Three dots hold
// their place until then, and the words replace them in the same spot.
let typingEl = null;

function showTyping() {
  if (typingEl) return;
  typingEl = caption('user', '');
  typingEl.classList.add('typing');
  typingEl.querySelector('.text').setAttribute('aria-label', 'Transcribing');
  typingEl.querySelector('.text').innerHTML = '<i></i><i></i><i></i>';
}

function hideTyping() {
  typingEl?.remove();
  typingEl = null;
}

function userCaption(text) {
  if (!typingEl) {
    if (text) caption('user', text);
    return;
  }
  if (!text) {
    hideTyping();
    return;
  }
  const line = typingEl.querySelector('.text');
  line.removeAttribute('aria-label');
  line.textContent = text;
  typingEl.classList.remove('typing');
  typingEl = null;
}

function setExpanded(expanded) {
  convoEl.classList.toggle('expanded', expanded);
  expandEl.setAttribute('aria-expanded', String(expanded));
  if (expanded) {
    captionsEl.scrollTop = captionsEl.scrollHeight;
    minimizeEl.focus();
  }
}

function setPaused(value) {
  paused = value;
  if (paused) speaker?.port.postMessage({ type: 'clear' });
  pauseEl.setAttribute('aria-pressed', String(paused));
  pauseEl.setAttribute('aria-label', paused ? 'Resume' : 'Pause');
  pauseEl.innerHTML = ICONS[paused ? 'play' : 'pause'];
  bubbleEl.toggleAttribute('data-paused', paused);
  updateOrb();
  idleStage = null;
  armIdleTimer();
}

function setMuted(value) {
  muted = value;
  muteEl.setAttribute('aria-pressed', String(muted));
  muteEl.setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
  muteEl.innerHTML = ICONS[muted ? 'micOff' : 'mic'];
}

async function startAudio() {
  audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
  await audioContext.audioWorklet.addModule('/audio-worklet.js');

  speaker = new AudioWorkletNode(audioContext, 'speaker');
  speaker.connect(audioContext.destination);
  speaker.port.onmessage = (event) => {
    if (event.data.type === 'cleared') {
      socket.send(JSON.stringify({ type: 'playback_cleared', droppedMs: event.data.droppedMs }));
    } else if (event.data.type === 'drained' && state === 'speaking') {
      greeted = true;
      socket.send(JSON.stringify({ type: 'playback_done' }));
      if (idleStage === 'pause') setPaused(true);
      setState('listening');
    }
  };

  mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const capture = new AudioWorkletNode(audioContext, 'mic-capture', { numberOfOutputs: 0 });
  capture.port.onmessage = (event) => {
    if (ready && greeted && !paused && !muted) socket.send(event.data);
  };
  audioContext.createMediaStreamSource(mic).connect(capture);
}

// In Docker the server resizes the CRM's screen to this window, so the live view fills it without bars.
function sendViewport() {
  socket.send(JSON.stringify({ type: 'viewport', width: window.innerWidth, height: window.innerHeight }));
}

// The server passes /vnc/* to noVNC; path tells noVNC where its stream is.
const VIEW_URL = '/vnc/vnc.html?autoconnect=1&resize=scale&path=vnc/websockify';

// The live view loads while the conversation connects; on Cloudflare it takes a few seconds.
// The CRM shows, and the agent greets, only once the server and the live view are both ready.
function revealView() {
  if (ready || !serverReady || !viewLoaded) return;
  ready = true;
  screenEl.hidden = false;
  emptyEl.hidden = true;
  setState('listening');
  socket.send(JSON.stringify({ type: 'view_ready' }));
}

screenEl.addEventListener('load', () => {
  if (screenEl.getAttribute('src') !== VIEW_URL) return; // about:blank after a conversation ends
  viewLoaded = true;
  revealView();
});

let resizeTimer;
window.addEventListener('resize', () => {
  if (!ready || !resizableScreen) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(sendViewport, 300);
});

function onServerMessage(message) {
  switch (message.type) {
    case 'ready':
      serverReady = true;
      idleMs = message.idleMs;
      localStorage.setItem(VISITED_KEY, '1');
      resizableScreen = message.resizableScreen;
      if (resizableScreen) sendViewport();
      revealView();
      break;
    case 'clear_playback': // The user started talking.
      userSpeaking = true;
      idleStage = null;
      speaker?.port.postMessage({ type: 'clear' });
      setState('listening');
      break;
    case 'user_done': // The user stopped talking; their words are being transcribed.
      showTyping();
      break;
    case 'transcript':
      if (message.who === 'You') {
        userSpeaking = false;
        userCaption(message.text);
        armIdleTimer();
      } else {
        caption('agent', message.text);
      }
      break;
    case 'tool_call':
      console.info('tool call', message.name, message.args);
      setState('working');
      break;
    case 'tool_result':
      console.info('tool result', message.name, message.result);
      setState('listening');
      break;
    case 'tool_error':
      console.error('tool failed', message.name, message.message);
      setState('listening');
      break;
    case 'error':
      caption('error', message.message);
      break;
    default:
      caption('error', `Unknown message from server: ${message.type}`);
  }
}

async function start() {
  hideTyping();
  captionsEl.replaceChildren();
  setExpanded(false);
  userSpeaking = false;
  setPaused(false);
  setMuted(false);
  setState('connecting');
  serverReady = viewLoaded = greeted = false;
  screenEl.hidden = true;
  emptyEl.hidden = false;
  screenEl.src = VIEW_URL;
  await startAudio();
  // First-time visitors are offered a walkaround; returning ones go straight to creating a contact.
  const visit = localStorage.getItem(VISITED_KEY) ? 'returning' : 'first';
  // wss on https (Cloudflare), ws on plain http (local Docker).
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${scheme}://${location.host}/voice?visit=${visit}`);
  socket.binaryType = 'arraybuffer';
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') {
      onServerMessage(JSON.parse(event.data));
      return;
    }
    if (paused) return;
    userSpeaking = false;
    if (state !== 'working') setState('speaking');
    speaker.port.postMessage(event.data, [event.data]);
  };
  socket.onclose = (event) => {
    if (socket) {
      // The server gives a reason when it refuses the conversation, e.g. another one is running.
      caption('error', event.reason || 'Disconnected from server');
      stop();
    }
  };
}

function stop() {
  const closing = socket;
  socket = null;
  ready = serverReady = false;
  clearTimeout(idleTimer);
  closing?.close();
  // The live view's stream also keeps the container awake, so it closes with the conversation.
  screenEl.src = 'about:blank';
  screenEl.hidden = true;
  emptyEl.hidden = false;
  mic?.getTracks().forEach((track) => track.stop());
  audioContext?.close();
  mic = audioContext = speaker = null;
  setPaused(false);
  setState('idle');
}

bubbleEl.addEventListener('click', () => {
  if (state !== 'idle') {
    stop();
    // Ending the conversation hides the transcript (an empty list hides the card).
    hideTyping();
    captionsEl.replaceChildren();
    setExpanded(false);
    return;
  }
  start().catch((error) => {
    stop();
    caption('error', `Could not start: ${error.message ?? error}`);
  });
});

pauseEl.addEventListener('click', () => setPaused(!paused));
muteEl.addEventListener('click', () => setMuted(!muted));
expandEl.addEventListener('click', () => setExpanded(true));
minimizeEl.addEventListener('click', () => setExpanded(false));

endIconEl.innerHTML = ICONS.x;
minimizeEl.innerHTML = ICONS.chevronDown;
setPaused(false);
setMuted(false);
setState('idle');
