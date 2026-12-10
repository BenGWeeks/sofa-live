/**
 * The server's only logger. Every line goes through `redact`, so a pairing code or a key can
 * never reach the terminal or the journal, even inside an error.
 */
const PATTERNS: RegExp[] = [
  /bunker:\/\/[^\s"'<>]*/gi,
  /\blnbc[0-9a-z]{20,}/gi,
  /nostrconnect:\/\/[^\s"'<>]*/gi,
  /\bnsec1[02-9ac-hj-np-z]{20,}/gi,
  /\b[0-9a-f]{64}\b/gi,
];

export function redact(text: string): string {
  let out = text;
  for (const re of PATTERNS) out = out.replace(re, '[redacted]');
  return out;
}

function format(parts: unknown[]): string {
  return redact(parts.map((p) => (p instanceof Error ? p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' '));
}

export const log = {
  info: (...parts: unknown[]) => console.log(`[sofa-live] ${format(parts)}`),
  warn: (...parts: unknown[]) => console.warn(`[sofa-live] ${format(parts)}`),
  error: (...parts: unknown[]) => console.error(`[sofa-live] ${format(parts)}`),
};
