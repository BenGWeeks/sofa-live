// `npm run check`, after the build: the page in this repo's dist/ is the release this version
// ships, with chat posting and zaps locked off. `node scripts/check-build.ts` always scans the
// repo's own dist/ (nothing in the environment can point it elsewhere); the tests call scanBuild
// on made-up builds. (Modelled on Sofa Podcasts' scripts/check-build.ts.)
//
// - The flags are the real exports of shared/features.ts (imported, not read as text), and must be
//   exactly CHAT_POSTING = false and ZAPS = false.
// - The app is what index.html loads (comments taken out): its module script, then every script
//   and stylesheet reachable from it. That app must be there (its own markers). No file anywhere in
//   the build may hold what posting or zaps would: their API paths, their screens or their words.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAT_POSTING, FOLLOWING, ZAPS } from '../shared/features.ts';

export const DIST = join(fileURLToPath(new URL('..', import.meta.url)), 'dist');

/** Strings only chat posting's code holds. */
export const POSTING_ONLY = ['Say something', 'Post to chat', 'Posted to chat', 'sign_event:1311', 'Allow posting'];
/** Strings only the zaps' code holds. */
export const ZAP_ONLY = ['/api/zap', 'receive zaps', 'Zapped', 'sign_event:9734', 'Approve the zap', 'Zap comment', 'Hide code'];
/** Strings only Follow's code holds: with FOLLOWING on, the app must hold them. */
export const FOLLOW_MARKERS = ['This updates your public Nostr follow list', 'Your list: ', 'sofa-live:follow-explained', 'sofa-live:follow-known:', 'sofa-live-follow:'];
/** Strings no build may hold: a standing permission to sign follow lists (each is approved on the phone). */
export const NEVER = ['sign_event:3'];
/** Strings the app itself must hold: it is really there. */
export const APP_MARKERS = ['Hide adult streams', 'Sign in with Nostr', '/api/config'];

export interface ScanResult {
  problems: string[];
  /** Files index.html loads, directly or not. */
  loaded: number;
}

/** Scan the build in `dir`. `flags`: the features (tests only; the CLI uses shared/features.ts). */
export function scanBuild(dir: string, flags: { CHAT_POSTING: boolean; ZAPS: boolean; FOLLOWING: boolean } = { CHAT_POSTING, ZAPS, FOLLOWING }): ScanResult {
  const problems: string[] = [];
  if (flags.CHAT_POSTING !== false) problems.push(`CHAT_POSTING must be false in this version (it is ${flags.CHAT_POSTING})`);
  if (flags.ZAPS !== false) problems.push(`ZAPS must be false in this version (it is ${flags.ZAPS})`);
  if (flags.FOLLOWING !== true) problems.push(`FOLLOWING must be true in this version (it is ${flags.FOLLOWING})`);

  /** A path the page asks for ("/assets/x.js", "./x.js", "assets/x.js"), as a file in the build, or null. */
  const inBuild = (ref: string, from: string): string | null => {
    const clean = ref.split(/[?#]/)[0]!;
    const file = normalize(clean.startsWith('/') ? join(dir, clean) : clean.startsWith('./') || clean.startsWith('../') ? join(dirname(from), clean) : join(dir, clean));
    return file.startsWith(dir + sep) && existsSync(file) && statSync(file).isFile() ? file : null;
  };

  const index = join(dir, 'index.html');
  // Comments taken out first: a commented-out <script> loads nothing.
  const html = (existsSync(index) ? readFileSync(index, 'utf8') : '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const entries = [...html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map((m) => inBuild(m[1]!, index)).filter((f): f is string => !!f);
  if (!entries.length) problems.push('index.html loads no app (no module script found in the build)');
  const styles = [...html.matchAll(/<link\b[^>]*\brel=["'](?:stylesheet|modulepreload)["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi)].map((m) => inBuild(m[1]!, index)).filter((f): f is string => !!f);

  // Everything the entry can load: static and dynamic imports and Vite's preload lists name the files.
  const reachable = new Set<string>();
  const queue = [...entries, ...styles];
  while (queue.length) {
    const file = queue.shift()!;
    if (reachable.has(file)) continue;
    reachable.add(file);
    if (!file.endsWith('.js')) continue;
    for (const m of readFileSync(file, 'utf8').matchAll(/["'`]((?:\.{1,2}\/|\/?assets\/)[\w./-]+\.(?:js|css))["'`]/g)) {
      const next = inBuild(m[1]!, file);
      if (next && !reachable.has(next)) queue.push(next);
    }
  }
  const app = [...reachable].map((f) => readFileSync(f, 'utf8')).join('\n');
  for (const s of APP_MARKERS) if (!app.includes(s)) problems.push(`the app index.html loads lacks "${s}"`);
  // Follow is on: its code must really be in the app.
  for (const s of FOLLOW_MARKERS) if (!app.includes(s)) problems.push(`the app index.html loads lacks Follow's "${s}" (FOLLOWING is on)`);

  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
  for (const file of existsSync(dir) ? files(dir) : []) {
    if (!/\.(js|mjs|html|css|json|webmanifest|svg|map|txt)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const s of POSTING_ONLY) if (text.includes(s)) problems.push(`${file.slice(dir.length + 1)} holds "${s}" (CHAT_POSTING is off)`);
    for (const s of ZAP_ONLY) if (text.includes(s)) problems.push(`${file.slice(dir.length + 1)} holds "${s}" (ZAPS is off)`);
    for (const s of NEVER) if (text.includes(s)) problems.push(`${file.slice(dir.length + 1)} holds "${s}" (never asked for)`);
  }
  return { problems, loaded: reachable.size };
}

// Run as a script: the repo's own dist/, and only that.
const asScript = (() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (asScript) {
  const { problems, loaded } = scanBuild(DIST);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  // Only what was checked: the flags, and that no file holds posting's or zaps' strings.
  console.log(`build scan passed: CHAT_POSTING and ZAPS are false, FOLLOWING is true and Follow is in the app, and no file holds a posting or zap path, screen or word (${loaded} files loaded from index.html)`);
}
