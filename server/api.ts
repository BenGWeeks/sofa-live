/**
 * The local server's API, used by both `npm start` (server/main.ts) and the Vite dev server.
 * There is one path: GET /api/config (the relays). The page talks to relays and stream hosts
 * itself; the server fetches nothing.
 *
 * Who may call it: only this app's own page. The server listens on 127.0.0.1 only; every /api
 * request must name this server in its Host header (no DNS rebinding), come from its own origin
 * when the browser says where it came from, and carry the x-sofa-live header (which a page on
 * another site cannot add without a CORS preflight that is never answered). Only GET.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CLIENT_HEADER, type ServerConfig } from '../shared/api.ts';
import type { Env } from './env.ts';

export interface ApiDeps {
  env: Env;
  version: string;
  /** host:port values this server answers to. */
  allowedHosts: () => string[];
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
  /** Handle /api/*. Returns false for any other path (the caller serves files). */
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return false;
    if (req.method !== 'GET') { send(res, 405, { error: 'GET only' }); return true; }
    if (!isOwnRequest(req, deps.allowedHosts())) { send(res, 403, { error: 'Not allowed' }); return true; }
    if (url.pathname === '/api/config') {
      const config: ServerConfig = { relays: deps.env.relays, version: deps.version };
      send(res, 200, config);
      return true;
    }
    send(res, 404, { error: 'Unknown' });
    return true;
  };
}
