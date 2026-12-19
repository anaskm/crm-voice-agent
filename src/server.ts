import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { extname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { fitWindowToScreen, launchBrowser } from './crm.ts';
import { canResizeScreen, resizeScreen, type ScreenSize } from './screen.ts';
import { agentConfig, IDLE_MS, IDLE_NOTES, openStartPage, runTool, Walkaround, type IdleStage } from './agent.ts';
import { selectVoiceProvider } from './voice/index.ts';

const PORT = 3000;
const PUBLIC_DIR = join(import.meta.dirname, '..', 'public');
const CONTENT_TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript' };

// The live view (noVNC and its VNC stream) comes from websockify inside the container (start.sh).
// The server passes /vnc/* through to it, so the page uses one address and one port, locally and on Cloudflare.
const VNC_PORT = 6080;
const VNC_PREFIX = '/vnc/';

const createVoiceProvider = selectVoiceProvider();

// '/vnc/vnc.html?x' -> '/vnc.html?x'
function vncPath(url: string): string {
  return url.slice(VNC_PREFIX.length - 1);
}

function proxyVncRequest(req: IncomingMessage, res: ServerResponse): void {
  const upstream = httpRequest(
    { host: '127.0.0.1', port: VNC_PORT, method: req.method, path: vncPath(req.url as string), headers: req.headers },
    (vncRes) => {
      res.writeHead(vncRes.statusCode as number, vncRes.headers);
      vncRes.pipe(res);
    },
  );
  upstream.on('error', (error) => {
    console.error('Live view request failed:', error);
    if (res.headersSent) res.destroy();
    else res.writeHead(502).end();
  });
  req.pipe(upstream);
}

// The VNC stream is a WebSocket: replay the upgrade request to websockify, then copy bytes both ways.
function proxyVncUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
  const upstream = connect(VNC_PORT, '127.0.0.1', () => {
    const headers: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${req.method} ${vncPath(req.url as string)} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`);
    upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on('error', (error) => {
    console.error('Live view stream failed:', error);
    socket.destroy();
  });
  socket.on('error', () => upstream.destroy());
}

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/^\/$/, '/index.html');
  const type = CONTENT_TYPES[extname(path)];
  if (req.method !== 'GET' || !type || path.includes('..')) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': type }).end(await readFile(join(PUBLIC_DIR, path)));
}

// Resizes run one at a time; a window being dragged sends many sizes.
let screenQueue: Promise<unknown> = Promise.resolve();

function fitScreenToViewer(viewer: ScreenSize): Promise<ScreenSize> {
  const run = screenQueue.then(async () => {
    const screen = await resizeScreen(viewer);
    const page = await fitWindowToScreen();
    console.log(`screen ${screen.width}x${screen.height}, CRM page ${page.width}x${page.height}`);
    return page;
  });
  screenQueue = run.catch(() => undefined);
  return run;
}

// There is one CRM browser, so only one conversation can drive it at a time.
let conversationRunning = false;
const INACTIVITY_MS = 20 * 60 * 1000;

// Browser <-> server messages: binary frames are 16-bit PCM audio; text frames are JSON.
function startConversation(socket: WebSocket, request: IncomingMessage): void {
  if (conversationRunning) {
    socket.close(1013, 'Another conversation is running. Try again when it ends.');
    return;
  }
  const visit = new URL(request.url ?? '', 'http://localhost').searchParams.get('visit');
  if (visit !== 'first' && visit !== 'returning') {
    socket.close(1008, 'visit must be first or returning');
    return;
  }
  conversationRunning = true;
  const provider = createVoiceProvider();
  const walkaround = new Walkaround((note) => provider.prompt(note));
  const send = (message: Record<string, unknown>) => socket.send(JSON.stringify(message));
  let ready = false;

  // An open conversation keeps the container awake (and billed), so it ends after a quiet spell.
  // Activity: the user speaks, the agent speaks, or a tool runs. Mic audio alone carries silence too.
  let inactivityTimer: NodeJS.Timeout | undefined;
  function markActivity(): void {
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(
      () => socket.close(1000, `Ended after ${INACTIVITY_MS / 60000} minutes without activity.`),
      INACTIVITY_MS,
    );
  }
  markActivity();

  function onBrowserMessage(data: Buffer, isBinary: boolean): void {
    if (isBinary) {
      if (!ready) throw new Error('Audio arrived before the voice provider was ready');
      provider.sendAudio(data);
      return;
    }
    const message = JSON.parse(data.toString());
    switch (message.type) {
      // The page shows the CRM once it is ready and the live view has loaded; the agent greets then.
      case 'view_ready':
        if (!ready) throw new Error('view_ready arrived before the conversation was ready');
        provider.speakFirst();
        break;
      case 'playback_done':
        walkaround.playbackFinished();
        break;
      case 'playback_cleared':
        provider.playbackCleared(message.droppedMs);
        break;
      case 'idle': {
        if (!Object.hasOwn(IDLE_NOTES, message.stage)) throw new Error(`Unknown idle stage: ${message.stage}`);
        provider.prompt(IDLE_NOTES[message.stage as IdleStage]);
        break;
      }
      case 'viewport':
        fitScreenToViewer({ width: message.width, height: message.height }).catch((error: Error) => {
          console.error(error);
          send({ type: 'error', message: `Could not resize the CRM view: ${error.message}` });
        });
        break;
      default:
        throw new Error(`Unknown message from browser: ${message.type}`);
    }
  }

  socket.on('message', (data, isBinary) => {
    try {
      onBrowserMessage(data as Buffer, isBinary);
    } catch (error) {
      console.error(error);
      send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  });
  socket.on('error', (error) => console.error('Browser socket error:', error));
  socket.on('close', () => {
    conversationRunning = false;
    clearTimeout(inactivityTimer);
    walkaround.stop();
    provider.close();
  });

  const connected = provider.connect(agentConfig(visit), {
    audio: (pcm16) => {
      markActivity();
      walkaround.agentAudio();
      socket.send(pcm16);
    },
    replyDone: () => walkaround.replyFinished(),
    // Speech start comes before the agent's reply; the transcript can come after it.
    userSpeechStarted: () => {
      markActivity();
      walkaround.userSpoke();
      send({ type: 'clear_playback' });
    },
    userSpeechStopped: () => send({ type: 'user_done' }),
    userTranscript: (text) => send({ type: 'transcript', who: 'You', text }),
    agentTranscript: (text) => send({ type: 'transcript', who: 'Agent', text }),
    toolCall: async (name, args) => {
      markActivity();
      console.log(`tool ${name} ${JSON.stringify(args)}`);
      send({ type: 'tool_call', name, args });
      try {
        const result = await runTool(name, args, walkaround);
        send({ type: 'tool_result', name, result });
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`tool ${name} failed: ${message}`);
        send({ type: 'tool_error', name, message });
        throw error;
      }
    },
    error: (error) => {
      console.error(error);
      send({ type: 'error', message: error.message });
    },
    closed: (reason) => {
      console.error(reason);
      send({ type: 'error', message: reason });
      socket.close();
    },
  });
  Promise.all([browserReady.then(openStartPage), connected])
    .then(() => {
      ready = true;
      send({ type: 'ready', resizableScreen: canResizeScreen, idleMs: IDLE_MS });
    })
    .catch((error: Error) => {
      console.error(error);
      send({ type: 'error', message: `Could not start the conversation: ${error.message}` });
      socket.close();
    });
}

async function startBrowser(): Promise<void> {
  // Until a viewer sends its window size, the CRM screen matches the browser's 1280x800 window.
  if (canResizeScreen) await resizeScreen({ width: 1280, height: 800 });
  await launchBrowser();
}

// The server listens at once and Chromium starts meanwhile, so the page loads quickly even on a
// cold start; conversations wait for the browser. Without a browser the app is useless: exit.
const browserReady = startBrowser();
browserReady.catch((error) => {
  console.error('Could not start the CRM browser:', error);
  process.exit(1);
});

const server = createServer((req, res) => {
  if (req.url?.startsWith(VNC_PREFIX)) {
    proxyVncRequest(req, res);
    return;
  }
  serveStatic(req, res).catch((error) => {
    console.error(error);
    res.writeHead(500).end();
  });
});
// Two WebSockets share the port: the conversation (/voice) and the live view (/vnc/websockify).
const voiceServer = new WebSocketServer({ noServer: true });
voiceServer.on('connection', startConversation);
server.on('upgrade', (req, socket, head) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (path === '/voice') voiceServer.handleUpgrade(req, socket, head, (ws) => voiceServer.emit('connection', ws, req));
  else if (path.startsWith(VNC_PREFIX)) proxyVncUpgrade(req, socket, head);
  else socket.destroy();
});
server.listen(PORT, () => console.log(`Voice agent on http://localhost:${PORT} (VOICE_PROVIDER=${process.env.VOICE_PROVIDER})`));
