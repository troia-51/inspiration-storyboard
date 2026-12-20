import type { BoardDocument } from './types.ts';

/**
 * Project folder identity relative to the configured boardsFolder.
 * '.' = boards sitting directly inside boardsFolder (the Default Project).
 * './<Name>' = boards inside a first-level project subfolder.
 */
export type ProjectKey = '.' | `./${string}`;

export interface ProjectGroup {
  key: ProjectKey;
  name: string;
  folderPath: string;
  boards: BoardDocument[];
}

export function isWindowsReservedStem(name: string): boolean {
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

/**
 * Normalize a vault-relative POSIX folder path (e.g. 'Storyboard', '' for root '/').
 * Reject drive-qualified paths, traversal segments and control characters.
 */
export function normalizeVaultFolder(raw: string): string | null {
  if (typeof raw !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/' || trimmed === '.') return '';
  const parts = trimmed.split(/[/\\]+/).filter(part => part && part !== '.');
  if (/^[a-z]:/i.test(parts[0] ?? '') || parts.some(part => part.trim() === '..')) return null;
  return parts.join('/');
}

export function formatStoryboardTimestampName(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join('.');
  return `Storyboard ${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

export function storyboardFilenameStem(title: string, fallback = 'Storyboard'): string {
  // Keep Unicode titles intact and leave room for a collision suffix and extension.
  const clean = title.replace(/[\x00-\x1f\x7f<>:"/\\|?*#^[\]]+/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  const stem = clean && new TextEncoder().encode(clean).length <= 220 ? clean : fallback;
  return isWindowsReservedStem(stem) ? '_' + stem : stem;
}

export async function allocateUniqueStoryboardPath(
  folder: string,
  stem: string,
  exists: (path: string) => Promise<boolean> | boolean,
): Promise<string> {
  const dir = normalizeVaultFolder(folder);
  if (dir === null || stem.split(/[/\\]/).some(part => part.trim() === '..')) {
    throw new Error('Invalid vault folder or storyboard filename');
  }
  const name = storyboardFilenameStem(stem.replace(/[\x80-\x9f]/g, ' '));
  const base = dir ? `${dir}/${name}` : name;
  for (let i = 1; ; i++) {
    const path = `${base}${i === 1 ? '' : ' ' + i}.storyboard.md`;
    if (!await exists(path)) return path;
  }
}

/**
 * Validate a single Vault-relative file path for local Markdown / file linking.
 * Rejects traversal, absolute root, Windows drive letters, backslashes, control chars,
 * and Obsidian wikilink/URI delimiters.
 */
export function normalizeVaultLinkPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) return null;
  if (/[\\\x00-\x1f\x7f-\x9f|?#\[\]]|%(?:25|2e|2f|3a|5c)/i.test(trimmed)) return null;
  const parts = trimmed.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

function validateProjectName(clean: string): string | null {
  if (!clean || clean.length > 80) return null;
  if (clean.startsWith('.') || clean.endsWith('.')) return null;
  if (/[\x00-\x1f\x7f-\x9f<>:"/\\|?*#^[\]]/.test(clean)) return null;
  if (isWindowsReservedStem(clean)) return null;
  return clean;
}

/** Normalize a user-entered project name before creating the folder. */
export function normalizeProjectName(raw: unknown): string | null {
  return typeof raw === 'string' ? validateProjectName(raw.replace(/\s+/g, ' ').trim()) : null;
}

export function projectKeyFromName(name: string): ProjectKey | null {
  // An existing vault folder can have significant spaces inside its name.
  const clean = typeof name === 'string' ? validateProjectName(name.trim()) : null;
  return clean ? (`./${clean}` as ProjectKey) : null;
}

export function isValidProjectKey(value: unknown): value is ProjectKey {
  if (value === '.') return true;
  if (typeof value !== 'string' || !value.startsWith('./')) return false;
  return projectKeyFromName(value.slice(2)) === value;
}

/**
 * Derive which Project a `.storyboard.md` file belongs to, using strict path-segment matching.
 * Returns null if the file lives outside `boardsFolder` (e.g. opened via `extraFilePath`).
 */
export function projectKeyFromBoardPath(filePath: string, boardsFolder: string): ProjectKey | null {
  const normalizedBase = normalizeVaultFolder(boardsFolder);
  // Host paths contain literal filename characters, including brackets and percent signs.
  if (normalizedBase === null || typeof filePath !== 'string' || /^[a-z]:|[\\\x00-\x1f\x7f-\x9f]/i.test(filePath)) {
    return null;
  }

  const baseSegments = normalizedBase ? normalizedBase.split('/') : [];
  const fileSegments = filePath.split('/');
  if (fileSegments.length <= baseSegments.length || fileSegments.some(part => !part || part === '.' || part === '..')) {
    return null;
  }
  for (let i = 0; i < baseSegments.length; i++) {
    if (fileSegments[i] !== baseSegments[i]) return null;
  }

  const relativeSegments = fileSegments.slice(baseSegments.length);
  // File sits directly inside boardsFolder -> Default Project '.'
  if (relativeSegments.length === 1) return '.';
  // First subfolder inside boardsFolder determines the Project (deep nesting stays grouped under it)
  return projectKeyFromName(relativeSegments[0]) ?? '.';
}

export function projectFolderPath(projectKey: ProjectKey, boardsFolder: string): string {
  const base = normalizeVaultFolder(boardsFolder);
  if (base === null || !isValidProjectKey(projectKey)) throw new Error('Invalid vault folder');
  if (projectKey === '.') return base;
  const sub = projectKey.slice(2);
  return base ? `${base}/${sub}` : sub;
}

export function projectDisplayName(projectKey: ProjectKey, defaultWorkspaceTitle: string): string {
  if (projectKey === '.') {
    return defaultWorkspaceTitle.trim() || 'Workspace';
  }
  return projectKey.slice(2);
}

export function fileBasename(vaultPath: string): string {
  const parts = vaultPath.split('/');
  return parts[parts.length - 1] || vaultPath;
}

export function fileTitleFromVaultPath(vaultPath: string): string {
  return fileBasename(vaultPath).replace(/\.md$/i, '') || vaultPath;
}

/**
 * Group ordered boards into Projects while keeping Default Project ('.') first
 * and sorting named subfolder Projects stably (preserving first-seen order, then alpha for empty ones).
 */
export function groupBoardsByProject(
  boards: readonly BoardDocument[],
  resolveProjectKey: (board: BoardDocument) => ProjectKey | null,
  defaultWorkspaceTitle: string,
  boardsFolder = 'Storyboard',
  extraProjects: readonly ProjectKey[] = [],
): ProjectGroup[] {
  const map = new Map<ProjectKey, BoardDocument[]>();
  map.set('.', []);

  for (const key of extraProjects) {
    if (isValidProjectKey(key) && !map.has(key)) {
      map.set(key, []);
    }
  }

  for (const board of boards) {
    const rawKey = resolveProjectKey(board);
    const key: ProjectKey = rawKey && isValidProjectKey(rawKey) ? rawKey : '.';
    const list = map.get(key);
    if (list) list.push(board);
    else map.set(key, [board]);
  }

  const groups: ProjectGroup[] = [];
  const defaultBoards = map.get('.') ?? [];
  const hasNamedWithBoards = [...map.entries()].some(([k, list]) => k !== '.' && list.length > 0);
  if (defaultBoards.length > 0 || !hasNamedWithBoards || extraProjects.includes('.')) {
    groups.push({
      key: '.',
      name: projectDisplayName('.', defaultWorkspaceTitle),
      folderPath: projectFolderPath('.', boardsFolder),
      boards: defaultBoards,
    });
  }

  const namedKeys = [...map.keys()].filter(k => k !== '.').sort((a, b) => a.localeCompare(b));
  for (const key of namedKeys) {
    groups.push({
      key,
      name: projectDisplayName(key, defaultWorkspaceTitle),
      folderPath: projectFolderPath(key, boardsFolder),
      boards: map.get(key) ?? [],
    });
  }

  return groups;
}
