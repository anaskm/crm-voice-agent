import type { VoiceProvider } from './types.ts';
import { OpenAIRealtimeProvider } from './openai.ts';

type ProviderEntry = {
  requiredEnv: string[];
  create: () => VoiceProvider;
};

// Add a provider: write an adapter that implements VoiceProvider, then add one entry here.
const PROVIDERS: Record<string, ProviderEntry> = {
  openai: {
    requiredEnv: ['OPENAI_API_KEY', 'OPENAI_REALTIME_MODEL', 'OPENAI_VOICE'],
    create: () =>
      new OpenAIRealtimeProvider({
        apiKey: process.env.OPENAI_API_KEY as string,
        model: process.env.OPENAI_REALTIME_MODEL as string,
        voice: process.env.OPENAI_VOICE as string,
      }),
  },
};

// Picks the provider named by VOICE_PROVIDER and checks its settings once, at startup.
export function selectVoiceProvider(): () => VoiceProvider {
  const name = process.env.VOICE_PROVIDER;
  if (!name) throw new Error('Missing environment variable VOICE_PROVIDER');
  const entry = PROVIDERS[name];
  if (!entry) throw new Error(`Unknown VOICE_PROVIDER "${name}". Options: ${Object.keys(PROVIDERS).join(', ')}`);
  for (const key of entry.requiredEnv) {
    if (!process.env[key]) throw new Error(`VOICE_PROVIDER=${name} needs environment variable ${key}`);
  }
  return entry.create;
}
