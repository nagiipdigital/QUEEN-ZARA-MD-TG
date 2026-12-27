// Shared ffmpeg binary resolver.
// Order: $FFMPEG_PATH env -> system `ffmpeg` on PATH -> `ffmpeg-static`
// npm binary (downloaded automatically by `npm install` on Wispbyte).
// This makes the bot work on any Node 20+ host without a preinstalled
// ffmpeg, while still preferring the faster system binary when present.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

let cached = null;

function probeBinary(bin) {
  return new Promise((resolve) => {
    const proc = spawn(bin, ['-version'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} resolve(false); }, 5000);
    proc.on('error', () => { clearTimeout(timer); resolve(false); });
    proc.on('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

export async function getFfmpegPath() {
  if (cached) return cached;
  const candidates = [];
  if (process.env.FFMPEG_PATH?.trim()) candidates.push(process.env.FFMPEG_PATH.trim());
  candidates.push('ffmpeg');
  try {
    const mod = await import('ffmpeg-static');
    const staticPath = mod.default || mod;
    if (staticPath) candidates.push(staticPath);
  } catch {}
  for (const bin of candidates) {
    if (bin !== 'ffmpeg' && !existsSync(bin)) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await probeBinary(bin)) { cached = bin; return cached; }
  }
  // Last resort: return ffmpeg-static path if it exists on disk, else 'ffmpeg'
  // (callers will surface the clear ENOENT message).
  try {
    const mod = await import('ffmpeg-static');
    const staticPath = mod.default || mod;
    if (staticPath && existsSync(staticPath)) { cached = staticPath; return cached; }
  } catch {}
  cached = 'ffmpeg';
  return cached;
}

// Synchronous best-effort path for exec() command strings (owner's
// stickerTelegram style). Uses cached async resolution if already done,
// otherwise falls back to ffmpeg-static path on disk, else 'ffmpeg'.
export function getFfmpegPathSync() {
  if (cached) return cached;
  if (process.env.FFMPEG_PATH?.trim()) return process.env.FFMPEG_PATH.trim();
  try {
    const req = createRequire(import.meta.url);
    const p = req.resolve('ffmpeg-static');
    const dir = p.slice(0, p.lastIndexOf('/'));
    const bin = `${dir}/ffmpeg`;
    if (existsSync(bin)) return bin;
  } catch {}
  return 'ffmpeg';
}

export function shellQuote(s) {
  return `"${String(s).replace(/"/g, '\\"')}"`;
}
