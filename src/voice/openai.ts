import WebSocket from 'ws';
import { SAMPLE_RATE, type AgentConfig, type VoiceEvents, type VoiceProvider } from './types.ts';

const PCM_BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;

type RealtimeEvent = { type: string; [key: string]: any };
export type OpenAISettings = {
  apiKey: string;
  model: string; // e.g. gpt-realtime-2.1
  voice: string; // e.g. marin
};

type FunctionCall = { type: 'function_call'; name: string; call_id: string; arguments: string; status?: string };

// OpenAI Realtime API over a server-side WebSocket.
export class OpenAIRealtimeProvider implements VoiceProvider {
  private readonly settings: OpenAISettings;
  private ws: WebSocket | null = null;
  private events: VoiceEvents | null = null;
  private closing = false;

  // OpenAI rejects a new response while one runs, so a request waits for the running one to end.
  // Every response, including the reply to the user's turn, is created through requestResponse.
  private responseActive = false;
  private responseWanted = false;

  // The agent audio item now playing, and how much of it was sent to the browser.
  private audioItemId: string | null = null;
  private audioItemMs = 0;
  private interruptedItemId: string | null = null;

  constructor(settings: OpenAISettings) {
    this.settings = settings;
  }

  async connect(config: AgentConfig, events: VoiceEvents): Promise<void> {
    this.events = events;
    const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(this.settings.model)}`, {
      headers: { Authorization: `Bearer ${this.settings.apiKey}` },
    });
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });

    ws.on('message', (data) => this.onEvent(JSON.parse(data.toString())));
    ws.on('error', (error) => events.error(error));
    ws.on('close', (code, reason) => {
      if (!this.closing) events.closed(`OpenAI connection closed (${code}) ${reason}`);
    });

    this.send({
      type: 'session.update',
      session: {
        type: 'realtime',
        instructions: config.instructions,
        tools: config.tools.map((tool) => ({ type: 'function', ...tool })),
        tool_choice: 'auto',
        audio: {
          input: {
            format: { type: 'audio/pcm', rate: SAMPLE_RATE },
            transcription: { model: 'gpt-transcribe' },
            // create_response is off: OpenAI would start the reply on its own, racing requestResponse.
            turn_detection: { type: 'semantic_vad', eagerness: 'low', create_response: false, interrupt_response: true },
          },
          output: { format: { type: 'audio/pcm', rate: SAMPLE_RATE }, voice: this.settings.voice },
        },
      },
    });
  }

  speakFirst(): void {
    this.requestResponse();
  }

  sendAudio(pcm16: Buffer): void {
    this.send({ type: 'input_audio_buffer.append', audio: pcm16.toString('base64') });
  }

  playbackCleared(droppedMs: number): void {
    // Tell OpenAI how much of the interrupted reply the user actually heard.
    if (!this.audioItemId || droppedMs <= 0) return;
    const heardMs = Math.max(0, Math.floor(this.audioItemMs - droppedMs));
    this.send({ type: 'conversation.item.truncate', item_id: this.audioItemId, content_index: 0, audio_end_ms: heardMs });
    this.audioItemId = null;
  }

  prompt(note: string): void {
    this.send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: note }] },
    });
    this.requestResponse();
  }

  close(): void {
    this.closing = true;
    this.ws?.close();
  }

  private send(event: RealtimeEvent): void {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error('OpenAI connection is not open');
    this.ws.send(JSON.stringify(event));
  }

  private requestResponse(): void {
    if (this.responseActive) {
      this.responseWanted = true;
      return;
    }
    this.responseActive = true;
    this.responseWanted = false;
    this.send({ type: 'response.create' });
  }

  private onEvent(event: RealtimeEvent): void {
    const events = this.events as VoiceEvents;
    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        // OpenAI cancels the running reply itself (interrupt_response); drop its late audio too.
        this.interruptedItemId = this.audioItemId;
        events.userSpeechStarted();
        break;
      case 'input_audio_buffer.committed': // The user's turn ended.
        this.requestResponse();
        break;
      case 'input_audio_buffer.speech_stopped':
        events.userSpeechStopped();
        break;
      case 'conversation.item.input_audio_transcription.completed':
        // Empty too (noise): the browser drops the dots it shows while the words are on their way.
        events.userTranscript(event.transcript.trim());
        break;
      case 'response.created':
        this.responseActive = true;
        break;
      case 'response.output_audio.delta':
        this.onAudioDelta(event.item_id, Buffer.from(event.delta, 'base64'));
        break;
      case 'response.output_audio_transcript.done':
        events.agentTranscript(event.transcript);
        break;
      case 'response.done':
        this.responseActive = false;
        this.onResponseDone(event.response).catch((error) => events.error(error));
        break;
      case 'error':
        events.error(new Error(`OpenAI: ${event.error.message}`));
        break;
    }
  }

  private onAudioDelta(itemId: string, pcm16: Buffer): void {
    if (itemId === this.interruptedItemId) return;
    if (itemId !== this.audioItemId) {
      this.audioItemId = itemId;
      this.audioItemMs = 0;
    }
    this.audioItemMs += pcm16.length / PCM_BYTES_PER_MS;
    (this.events as VoiceEvents).audio(pcm16);
  }

  private async onResponseDone(response: { output: Array<{ type: string }> }): Promise<void> {
    const calls = response.output.filter(
      (item): item is FunctionCall => item.type === 'function_call' && (item as FunctionCall).status === 'completed',
    );
    for (const call of calls) {
      const output = await this.runCall(call);
      this.send({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(output) },
      });
    }
    if (calls.length === 0 && (response as { status?: string }).status === 'completed') (this.events as VoiceEvents).replyDone();
    if (calls.length || this.responseWanted) this.requestResponse();
  }

  // A failed tool goes back to the model as an error, so it can tell the user what went wrong.
  private async runCall(call: FunctionCall): Promise<unknown> {
    try {
      const result = await (this.events as VoiceEvents).toolCall(call.name, JSON.parse(call.arguments || '{}'));
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
