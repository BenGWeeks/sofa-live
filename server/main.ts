/**
 * `npm start`: serve the built app (dist/) and its API on http://127.0.0.1:PORT (5178), and
 * nothing else. No dependencies beyond Node itself. Sofa opens this address as a web app.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createApi } from './api.ts';
import { loadEnv, type Env } from './env.ts';
import { log } from './log.ts';

const projectDir = join(dirname(fileURLToPath(import.meta.url)), '..');
export const HOST = '127.0.0.1';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/**
 * Scripts only from here. Pictures and streams from https hosts anywhere (the app refuses
 * anything else before it asks); sockets to wss:// relays only. hls.js plays through
 * MediaSource (blob: media) and transmuxes in a blob: worker.
 */
export const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:", "media-src 'self' blob:", "worker-src 'self' blob:",
  "connect-src 'self' https: wss:", "font-src 'self'",
  "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
].join('; ');

/** host:port values the server answers to: the loopback address it listens on, by number or name. */
export const allowedHostsFor = (port: number): string[] => [`127.0.0.1:${port}`, `localhost:${port}`];

/** The request handler: the API, then the built page. Separate from listening, for tests. */
export function handler(env: Env, version: string, distDir = join(projectDir, 'dist')) {
  const hosts = allowedHostsFor(env.port);
  const api = createApi({ env, version, allowedHosts: () => hosts });
  return async (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> => {
    try {
      // No DNS rebinding: only this server's own names, for files as well as the API.
      if (!hosts.includes(req.headers.host ?? '')) { res.statusCode = 403; res.end(); return; }
      if (await api(req, res)) return;
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.end(); return; }
      let path: string;
      try { path = decodeURIComponent(new URL(req.url ?? '/', 'http://local').pathname); } catch { res.statusCode = 400; res.end(); return; }
      let file = normalize(join(distDir, path));
      if (!file.startsWith(distDir + sep) && file !== distDir) { res.statusCode = 404; res.end(); return; }
      // A single-page app: anything that is not a file is the page itself.
      try { if (!statSync(file).isFile()) file = join(distDir, 'index.html'); } catch { file = join(distDir, 'index.html'); }
      const body = readFileSync(file);
      res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');
      if (file.endsWith('index.html')) {
        res.setHeader('content-security-policy', CSP);
        res.setHeader('cache-control', 'no-cache');
      } else {
        res.setHeader('cache-control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      }
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (e) {
      log.error('request failed:', e);
      res.statusCode = 500;
      res.end();
    }
  };
}

export function serve(env: Env, version: string, distDir?: string, signals = false): Promise<Server> {
  const server = createServer(handler(env, version, distDir));
  if (signals) for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { server.close(); process.exit(0); });
  return new Promise((listening) => {
    server.listen(env.port, HOST, () => {
      log.info(`Sofa Live ${version} on http://${HOST}:${env.port} (${env.relays.length} relays)`);
      listening(server);
    });
  });
}

// `node server/main.ts`: the service, with .env.
const started = (): boolean => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (started()) {
  const version = (JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8')) as { version: string }).version;
  let env: Env;
  try { env = loadEnv(projectDir); } catch (e) {
    console.error(`Sofa Live: ${(e as Error).message}`);
    process.exit(1);
  }
  void serve(env, version, undefined, true);
}
