export const normalizePath: typeof import('obsidian').normalizePath = path =>
  path.replace(/[\\/]+/g, '/').replace(/^\/|\/$/g, '').replace(/[\u00a0\u202f]/g, ' ').normalize('NFC');
