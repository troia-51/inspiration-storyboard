import { isHttpUrl, type SourceKind } from './types.ts';

export const xHosts = new Set(['x.com', 'twitter.com', 'mobile.twitter.com', 'mobile.x.com']);

export function hostname(url: URL) {
  return url.hostname.replace(/^www\./, '');
}

function blockedHost(host: string) {
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  // URL canonicalizes shortened, octal and hexadecimal IPv4 addresses and compresses IPv6.
  if (host.startsWith('[')) {
    const ip = host.slice(1, -1);
    if (ip === '::' || ip === '::1' || /^(?:f[cd][\da-f]{2}|fe[89ab][\da-f]|ff[\da-f]{2}):/.test(ip)) return true;
    const mapped = /^::(?:ffff:)?([\da-f]{1,4}):([\da-f]{1,4})$/.exec(ip);
    if (!mapped) return false;
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    host = [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19));
}

export function isPublicHttpUrl(url: URL) {
  return isHttpUrl(url.href) && !blockedHost(url.hostname.replace(/\.+$/, ''));
}

export function parseXUrl(url: string) {
  if (!isHttpUrl(url)) return null;
  const parsed = new URL(url);
  if (!xHosts.has(hostname(parsed))) return null;
  const path = parsed.pathname.replace(/^\/i\/web\/status\//, '/i/status/');
  const match = /^\/(\w{1,15})\/(?:status|statuses|article)\/(\d{1,20})(?:\/(?:photo|video)\/\d+)?\/?$/.exec(path);
  return match ? { handle: match[1], tweetId: match[2] } : null;
}

export function parseGitHubUrl(url: string) {
  if (!isHttpUrl(url)) return null;
  const parsed = new URL(url);
  if (hostname(parsed) !== 'github.com') return null;
  const [owner, name] = gitHubPath(url);
  const repo = name?.replace(/\.git$/i, '');
  if (!owner || !repo || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner) ||
    !/^[\w.-]{1,100}$/.test(repo) || repo === '.' || repo === '..') return null;
  return { owner, repo };
}

// Inspect the original path before URL normalization removes dot segments or converts backslashes.
function gitHubPath(url: string) {
  return url.split(/[?#]/, 1)[0].split('/').slice(3);
}

export type GitHubTarget =
  | { kind: 'repo'; owner: string; repo: string }
  | { kind: 'blob'; owner: string; repo: string; ref: string; path: string }
  | { kind: 'issue'; owner: string; repo: string; number: number }
  | { kind: 'pr'; owner: string; repo: string; number: number };

export function parseGitHubTarget(url: string): GitHubTarget | null {
  const repository = parseGitHubUrl(url);
  if (!repository || /[\\\x00-\x1f\x7f-\x9f]/.test(url.split(/[?#]/, 1)[0])) return null;
  const [, , route, ...rest] = gitHubPath(url);
  if (route === 'blob') {
    if (rest.length < 2) return null;
    for (const segment of rest) {
      if (!segment || segment === '.' || segment === '..' || /%(?:25)*(?:2e|2f|5c)/i.test(segment)) return null;
      try {
        if (/[\x00-\x1f\x7f-\x9f]/.test(decodeURIComponent(segment))) return null;
      } catch {
        return null;
      }
    }
    return { ...repository, kind: 'blob', ref: rest[0], path: rest.slice(1).join('/') };
  }
  if (rest.at(-1) === '') rest.pop();
  if (route === 'pull' || (route === 'issues' && rest.length)) {
    if (!/^[1-9]\d{0,9}$/.test(rest[0])) return null;
    const number = Number(rest[0]);
    if (route === 'issues') return rest.length === 1 ? { ...repository, kind: 'issue', number } : null;
    if (rest.length > 2 || (rest.length === 2 && !['files', 'commits', 'checks'].includes(rest[1]))) return null;
    return { ...repository, kind: 'pr', number };
  }
  return { ...repository, kind: 'repo' };
}

export function detectSourceKind(url: string): SourceKind {
  if (parseXUrl(url)) return 'x';
  if (parseGitHubUrl(url)) return 'github';
  if (isHttpUrl(url)) {
    const host = hostname(new URL(url));
    if (host === 'pin.it' || /(^|\.)pinterest\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host)) {
      return 'pinterest';
    }
  }
  return 'other';
}

export function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function count(value: unknown) {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
