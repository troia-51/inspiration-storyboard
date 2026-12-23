import type { BoardDocument, InboxItem, SiteConfig, SitePatch, SourceKind, WorkspaceState } from '../core/types';
import { isSiteConfig } from '../core/types';

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore non-json error body
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export async function loadWorkspace(): Promise<WorkspaceState> {
  if (import.meta.env.DEV) {
    const res = await fetch('/__local/workspace', { cache: 'no-store' });
    const contentType = res.headers.get('content-type') ?? '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as WorkspaceState;
      if (data.mode === 'local') return data;
    }
    if (!res.ok && res.status !== 404) {
      return parseJson<WorkspaceState>(res);
    }
  }
  const res = await fetch('/public-data.json', { cache: 'no-store' });
  return parseJson<WorkspaceState>(res);
}

export async function saveBoardRemote(board: BoardDocument): Promise<BoardDocument> {
  const res = await fetch(`/__local/boards/${encodeURIComponent(board.id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(board),
  });
  return parseJson<BoardDocument>(res);
}

export async function createBoardRemote(input: {
  slug: string;
  title: string;
  description?: string;
  published?: boolean;
}): Promise<BoardDocument> {
  const res = await fetch('/__local/boards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson<BoardDocument>(res);
}

export async function deleteBoardRemote(id: string): Promise<void> {
  const res = await fetch(`/__local/boards/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Delete board failed (${res.status})`);
}

export async function restoreBoardRemote(board: BoardDocument): Promise<BoardDocument> {
  const res = await fetch('/__local/boards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(board),
  });
  return parseJson<BoardDocument>(res);
}

export async function captureUrlRemote(url: string): Promise<InboxItem> {
  const res = await fetch('/__local/inbox/capture-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return parseJson<InboxItem>(res);
}

export async function refetchUrlRemote(url: string): Promise<InboxItem> {
  const res = await fetch('/__local/refetch-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return parseJson<InboxItem>(res);
}

export async function pasteImageRemote(input: {
  dataUrl: string;
  caption?: string;
  url?: string;
  sourceKind?: SourceKind;
}): Promise<InboxItem> {
  const res = await fetch('/__local/inbox/paste-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJson<InboxItem>(res);
}

export async function deleteInboxItemRemote(id: string): Promise<void> {
  const res = await fetch(`/__local/inbox/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Delete inbox item failed (${res.status})`);
}

export async function promoteInboxRemote(
  id: string,
  boardId: string,
  x: number,
  y: number,
): Promise<{ board: BoardDocument; inbox: InboxItem[] }> {
  const res = await fetch(`/__local/inbox/${encodeURIComponent(id)}/promote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ boardId, x, y }),
  });
  return parseJson<{ board: BoardDocument; inbox: InboxItem[] }>(res);
}

export async function demoteToInboxRemote(
  itemId: string,
  boardId: string,
): Promise<{ board: BoardDocument; inbox: InboxItem[] }> {
  const res = await fetch(`/__local/boards/${encodeURIComponent(boardId)}/demote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemId }),
  });
  return parseJson<{ board: BoardDocument; inbox: InboxItem[] }>(res);
}

export async function saveSiteRemote(patch: SitePatch): Promise<SiteConfig> {
  const res = await fetch('/__local/site', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.boardOrder !== undefined ? { boardOrder: patch.boardOrder } : {}),
    }),
  });
  const saved = await parseJson<unknown>(res);
  if (!isSiteConfig(saved)) throw new Error('Invalid site configuration returned by server');
  return saved;
}
