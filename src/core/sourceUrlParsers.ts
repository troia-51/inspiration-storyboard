import { isHttpUrl, type SourceKind } from './types.ts';

export const xHosts = new Set(['x.com', 'twitter.com', 'mobile.twitter.com', 'mobile.x.com']);

export function hostname(url: URL) {
  return url.hostname.replace(/^www\./, '');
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
  const [, owner, name] = parsed.pathname.split('/');
  const repo = name?.replace(/\.git$/i, '');
  if (!owner || !repo || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner) ||
    !/^[\w.-]{1,100}$/.test(repo) || repo === '.' || repo === '..') return null;
  return { owner, repo };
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
