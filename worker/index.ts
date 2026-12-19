// Cloudflare entry point. The app runs unchanged in a Cloudflare Container, built from the same
// Dockerfile as the local setup; this Worker only starts it and forwards every request to it,
// WebSockets included.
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

export default {
  // One container: one CRM browser, as in Docker locally.
  fetch(request: Request, env: Env): Promise<Response> {
    return getContainer(env.APP).fetch(request);
  },
};
