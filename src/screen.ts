import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// In Docker the CRM browser draws on a virtual screen (Xvfb) that can change size up to SCREEN_MAX.
// Without Docker there is no virtual screen, and SCREEN_MAX is not set.
const SCREEN_MAX = process.env.SCREEN_MAX;
const MIN_WIDTH = 800;
const MIN_HEIGHT = 500;

export const canResizeScreen = SCREEN_MAX !== undefined;

export type ScreenSize = { width: number; height: number };

let output: string | undefined; // The virtual screen's xrandr output, read once.
const addedModes = new Set<string>();

async function xrandr(args: string[]): Promise<string> {
  const { stdout } = await run('xrandr', args);
  return stdout;
}

async function screenOutput(): Promise<string> {
  if (!output) {
    const query = await xrandr(['--query']);
    const match = query.match(/^(\S+) connected/m);
    if (!match) throw new Error(`xrandr shows no connected output:\n${query}`);
    output = match[1];
  }
  return output;
}

// The screen can't be smaller than its output's mode, so resizing means switching the output to a
// mode of the new size; xrandr then resizes the screen to match. Xvfb ignores mode timings, so the
// timings here are placeholders.
async function setScreenSize(size: ScreenSize): Promise<void> {
  const out = await screenOutput();
  const mode = `crm_${size.width}x${size.height}`;
  if (!addedModes.has(mode)) {
    const { width: w, height: h } = size;
    await xrandr(['--newmode', mode, '60', `${w}`, `${w + 1}`, `${w + 2}`, `${w + 3}`, `${h}`, `${h + 1}`, `${h + 2}`, `${h + 3}`]);
    await xrandr(['--addmode', out, mode]);
    addedModes.add(mode);
  }
  await xrandr(['--output', out, '--mode', mode]);
}

// Resizes the virtual screen to the viewer's window size, scaled down if it is larger than SCREEN_MAX.
export async function resizeScreen(viewer: ScreenSize): Promise<ScreenSize> {
  if (!SCREEN_MAX) throw new Error('The CRM screen can only be resized in Docker (SCREEN_MAX is not set)');
  if (!Number.isInteger(viewer.width) || !Number.isInteger(viewer.height) || viewer.width <= 0 || viewer.height <= 0) {
    throw new Error(`Invalid window size: ${JSON.stringify(viewer)}`);
  }
  const [maxWidth, maxHeight] = SCREEN_MAX.split('x').map(Number);
  const scale = Math.min(1, maxWidth / viewer.width, maxHeight / viewer.height);
  const size = {
    width: Math.max(MIN_WIDTH, Math.round(viewer.width * scale)),
    height: Math.max(MIN_HEIGHT, Math.round(viewer.height * scale)),
  };
  await setScreenSize(size);
  return size;
}
