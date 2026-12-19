// The contract every voice provider implements. The rest of the app (server, browser, CRM tools)
// only talks to this interface, so adding a provider means adding one adapter file.

export const SAMPLE_RATE = 24000; // Audio in and out is 16-bit mono PCM at this rate.

export type ToolDef = {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
};

export type AgentConfig = {
  instructions: string;
  tools: ToolDef[];
};

export type VoiceEvents = {
  audio(pcm16: Buffer): void;
  userSpeechStarted(): void; // The browser must stop playback now.
  userSpeechStopped(): void; // The user finished talking; their transcript is coming.
  userTranscript(text: string): void;
  replyDone(): void; // The agent finished a reply that called no tools.
  agentTranscript(text: string): void;
  toolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
  error(error: Error): void; // The conversation goes on.
  closed(reason: string): void; // The provider connection ended; the conversation is over.
};

export interface VoiceProvider {
  // Connects and configures the agent. The agent stays quiet until speakFirst.
  connect(config: AgentConfig, events: VoiceEvents): Promise<void>;
  // Lets the agent open the conversation. The server calls it once the CRM is on screen.
  speakFirst(): void;
  sendAudio(pcm16: Buffer): void;
  // After userSpeechStarted, the browser reports how much queued agent audio it dropped.
  playbackCleared(droppedMs: number): void;
  // Adds a note from the app (not the user) to the conversation and lets the agent respond to it.
  prompt(note: string): void;
  close(): void;
}
