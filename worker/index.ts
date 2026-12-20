// Cloudflare entry point. The app runs unchanged in a Cloudflare Container, built from the same
// Dockerfile as the local setup; this Worker only picks the visitor's container, starts it and
// forwards every request to it, WebSockets included.
import { Container, getContainer } from '@cloudflare/containers';

type Env = { APP: DurableObjectNamespace<App> } & Record<string, unknown>;

export class App extends Container<Env> {
  defaultPort = 3000;
  sleepAfter = '5m';

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Every Worker variable and secret goes to the app, as all of .env does locally.
    this.envVars = Object.fromEntries(
      Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  }
}

const VISITOR_COOKIE = 'visitor';
// A month, so a returning visitor reaches their own container again while it is still awake.
const VISITOR_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

export default {
  // Each visitor gets their own container, so visitors don't wait for each other. The cookie keeps
  // the page, the live view and the voice connection on that one container. max_instances in
  // wrangler.jsonc caps how many run at once.
  async fetch(request: Request, env: Env): Promise<Response> {
    const visitor = readVisitor(request);
    const id = visitor ?? crypto.randomUUID();
    const response = await getContainer(env.APP, id).fetch(request);
    // The library answers 503 when no instance is free (all in use) or one is still being provisioned.
    if (response.status === 503) return busy();
    if (visitor) return response;
    const withCookie = new Response(response.body, response);
    withCookie.headers.append(
      'Set-Cookie',
      `${VISITOR_COOKIE}=${id}; Path=/; Max-Age=${VISITOR_COOKIE_MAX_AGE}; HttpOnly; Secure; SameSite=Lax`,
    );
    return withCookie;
  },
};

function readVisitor(request: Request): string | undefined {
  const cookies = request.headers.get('Cookie') ?? '';
  return cookies.match(new RegExp(`(?:^|;\\s*)${VISITOR_COOKIE}=([\\w-]+)`))?.[1];
}

function busy(): Response {
  return new Response('The demo is at capacity or starting up. Try again in a few minutes.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
