# CRM Voice Agent

A voice agent that creates a Contact in a public CRM demo (https://demo.espocrm.com) by driving a real browser. You talk to it, it talks back, and you watch the browser on the same page.

## Run

1. Copy `.env.example` to `.env`. Set `VOICE_PROVIDER` and that provider's settings (for OpenAI: key, model and voice).
2. Start it:

   ```bash
   docker compose up --build
   ```

3. Open http://localhost:3300 (or your `DOCKER_APP_PORT`) in Chrome, click **Start talking**, and allow the microphone. Headphones help: they stop the agent from hearing itself.

The right side of the page is a live view of the Chromium window inside the container.

## Deploy to Cloudflare

The same Docker image runs as a Cloudflare Container, behind a small Worker (`worker/index.ts`, config in `wrangler.jsonc`). You need a Workers Paid plan, and Docker running locally: Wrangler builds the image.

1. Log in:

   ```bash
   npx wrangler login
   ```

2. Deploy. The first time, Cloudflare takes a few minutes to provision the container.

   ```bash
   npm run deploy
   ```

3. Give the app its settings. This uploads every line of `.env` as a Worker secret, and the Worker passes them all to the container:

   ```bash
   npx wrangler secret bulk .env
   ```

4. Open the `https://espo-voice-agent.<your-subdomain>.workers.dev` address that the deploy printed.

- The container starts on the first request and sleeps 5 minutes after the last connection closes. An open conversation keeps it awake, so the server ends a conversation after 20 minutes without activity (no one speaks, no tool runs), paused ones included. After a cold start the page loads quickly, but the first conversation stays on "Connecting" while Chromium starts and logs into the CRM.
- One conversation at a time, as locally. Anyone can open the link, so protect it with Cloudflare Access and set a budget limit in your voice provider's account.

## Try it

- "Add a new contact: Maria Gonzalez, email maria@example.com, she works at Intelacard."
- Interrupt before it saves: "Wait, the last name is Gonzales, with an S."
- Ask a question halfway: "Which fields are required?"
- After it saves: "What did you just do?" Then open the record shown on screen.

## How it is built

```
Browser (mic, speaker, transcript)
   │  one WebSocket: PCM audio + JSON messages
   ▼
src/server.ts ──► src/voice/<provider>.ts ──► voice provider API
   │
   └──► src/agent.ts (instructions, tools) ──► src/crm.ts (Playwright) ──► CRM
```

- `src/crm.ts`: Playwright actions on the CRM screen. No voice or model code.
- `src/agent.ts`: agent instructions, and each tool's definition next to the CRM action it runs. Actions run one at a time.
- `src/voice/types.ts`: the `VoiceProvider` interface every provider implements.
- `src/voice/openai.ts`: OpenAI Realtime adapter.
- `src/voice/index.ts`: picks the provider from `VOICE_PROVIDER`, and checks its keys at startup.
- `src/server.ts`: starts Chromium, serves the page, and connects each browser to a provider. It also passes `/vnc/*` to noVNC, so the page and the live view share one port.
- `public/`: the page. It knows nothing about providers: it sends mic audio and plays what comes back.
- `worker/index.ts`: Cloudflare only. Starts the container and forwards every request to it.
- `worker/public/`: Cloudflare only. Served directly, without waking the container: `technical-notes.pdf`, printed from `docs/technical-notes.html`.

### Add a voice provider

1. Write `src/voice/<name>.ts` that implements `VoiceProvider`. It gets 24 kHz 16-bit mono PCM in, sends the same out, and reports transcripts, tool calls and "user started speaking".
2. Add one entry to `PROVIDERS` in `src/voice/index.ts`, with the environment variables it needs.
3. Set `VOICE_PROVIDER=<name>` and its settings in `.env`, and list them in `.env.example`.

### Interruptions

When the provider reports that the user started speaking, the server tells the browser to stop playback. The browser reports how much queued audio it dropped, and the provider uses that to record what the user actually heard.

## Notes

- The agent keeps replies short. Before saving it asks whether you want a read-back, and it saves only after you say so.
- The demo is shared and public. Other people can edit the same data, and it is reset from time to time.
- Account search matches the start of the account name, as the CRM's own autocomplete does.
