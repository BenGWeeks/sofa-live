/**
 * The local server's API, used by both `npm start` (server/main.ts) and the Vite dev server.
 * GET /api/config (the relays). With ZAPS unlocked (shared/features.ts), and only then, also
 * GET /api/zap/info and POST /api/zap/invoice (server/zaps.ts): the only fetching the server
 * does. The page talks to relays and stream hosts itself.
 *
 * Who may call it: only this app's own page. The server listens on 127.0.0.1 only; every /api
 * request must name this server in its Host header (no DNS rebinding), come from its own origin
 * when the browser says where it came from, and carry the x-sofa-live header (which a page on
 * another site cannot add without a CORS preflight that is never answered). GET only, but for
 * the zap invoice (POST, a small JSON body).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CLIENT_HEADER, type ServerConfig } from '../shared/api.ts';
import { ZAPS } from '../shared/features.ts';
import { ZAP_INFO_PATH, ZAP_INVOICE_PATH } from '../shared/zaps.ts';
import type { Env } from './env.ts';
import { log } from './log.ts';
import { ZapRefused, Zaps } from './zaps.ts';

/** The largest request body taken (the zap invoice request). */
export const MAX_BODY = 32 * 1024;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers['content-length']) > MAX_BODY) throw new HttpError(413, 'Too big');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'Too big');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { throw new HttpError(400, 'Not JSON'); }
}

export interface ApiDeps {
  env: Env;
  version: string;
  /** host:port values this server answers to. */
  allowedHosts: () => string[];
  /** Tests: the features (else shared/features.ts) and a zap service with fakes. */
  features?: { zaps: boolean };
  zaps?: Zaps;
}

export function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(JSON.stringify(body));
}

/** Is this request from our own page? */
export function isOwnRequest(req: Pick<IncomingMessage, 'headers'>, allowedHosts: string[]): boolean {
  const host = req.headers.host ?? '';
  if (!allowedHosts.includes(host)) return false;
  // The page's own origin is exactly the address it asked: http:// and this very Host.
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return false;
  return req.headers[CLIENT_HEADER] === '1';
}

export function createApi(deps: ApiDeps) {
  // Locked: no zap service is made, and its paths are unknown (404).
  const zaps = (deps.features?.zaps ?? ZAPS) ? (deps.zaps ?? new Zaps()) : null;
  /** Handle /api/*. Returns false for any other path (the caller serves files). */
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return false;
    const post = !!zaps && url.pathname === ZAP_INVOICE_PATH;
    if (req.method !== (post ? 'POST' : 'GET')) { send(res, 405, { error: post ? 'POST only' : 'GET only' }); return true; }
    if (!isOwnRequest(req, deps.allowedHosts())) { send(res, 403, { error: 'Not allowed' }); return true; }
    if (url.pathname === '/api/config') {
      const config: ServerConfig = { relays: deps.env.relays, version: deps.version };
      send(res, 200, config);
      return true;
    }
    if (zaps && (url.pathname === ZAP_INFO_PATH || post)) {
      try {
        if (post) {
          if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'JSON only');
          send(res, 200, await zaps.invoice((await readJson(req)) as never));
        } else send(res, 200, await zaps.info(url.searchParams.get('address')));
      } catch (e) {
        if (e instanceof HttpError) send(res, e.status, { error: e.message });
        else if (e instanceof ZapRefused) {
          log.info('zap refused:', e.message, (e.cause as Error | undefined)?.message ?? '');
          send(res, 422, { error: e.message });
        } else {
          log.warn('zap failed:', (e as Error).message);
          send(res, 502, { error: 'Couldn’t reach the streamer’s Lightning address. Try again.' });
        }
      }
      return true;
    }
    send(res, 404, { error: 'Unknown' });
    return true;
  };
}
