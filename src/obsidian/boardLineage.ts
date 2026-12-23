import type { BoardDocument } from '../core/types';

export function createBoardLineageTracker<FileRef extends object>(options: {
  hasFileIdentity: boolean;
  getFile(id: string): FileRef | undefined;
}) {
  const issued = new WeakMap<object, BoardDocument>();
  const baseFiles = new WeakMap<BoardDocument, FileRef>();
  const collections = ['items', 'aiNotes', 'judgmentNotes', 'connections', 'texts', 'strokes'] as const;
  const submissions = new Map<string, {
    ancestor: BoardDocument; submitted: BoardDocument; superseded: boolean;
  }>();

  // A deletion can replace every collection. Keep untouched rows as a second
  // way to find the baseline, without reparenting an older draft on save.
  function issue(board: BoardDocument, base: BoardDocument, file = options.getFile(board.id)): BoardDocument {
    // An explicit reload can replace the index while an edit still descends from the old file.
    if (file && options.hasFileIdentity) baseFiles.set(base, file);
    const result = { ...board };
    issued.set(result, base);
    for (const key of collections) {
      const rows = board[key];
      if (!rows) continue;
      const unique = rows.map(row => {
        const uniqueRow = issued.has(row) ? { ...row } : row;
        issued.set(uniqueRow, base);
        return uniqueRow;
      });
      Object.assign(result, { [key]: unique });
      issued.set(unique, base);
    }
    return result;
  }

  function ancestorOf(board: BoardDocument) {
    const direct = issued.get(board);
    if (direct) return direct;
    for (const key of collections) {
      const rows = board[key];
      const ancestor = rows && issued.get(rows);
      if (ancestor?.id === board.id) return ancestor;
    }
    for (const key of collections) {
      for (const row of board[key] ?? []) {
        const ancestor = issued.get(row);
        if (ancestor?.id === board.id) return ancestor;
      }
    }
  }

  // Edits made while this write is queued can reuse new arrays or rows
  // from the submission, even when the returned board shares them.
  function inherit(board: BoardDocument) {
    const inherited = ancestorOf(board);
    if (inherited) {
      issued.set(board, inherited);
      for (const key of collections) {
        const rows = board[key];
        if (!rows || issued.has(rows)) continue;
        issued.set(rows, inherited);
        for (const row of rows) if (!issued.has(row)) issued.set(row, inherited);
      }
    }
    return inherited;
  }

  function submissionBase(board: BoardDocument, entry: { lastKnownBoard: BoardDocument }) {
    const previous = submissions.get(board.id);
    const ancestor = ancestorOf(board) ?? (previous?.superseded ? previous.ancestor : entry.lastKnownBoard);
    const base = previous?.ancestor === ancestor ? previous.submitted : ancestor;
    return { ancestor, base };
  }

  return {
    issue,
    inherit,
    submissionBase,
    baseFile: (base: BoardDocument) => baseFiles.get(base),
    recordSubmission(submitted: BoardDocument, ancestor: BoardDocument) {
      submissions.set(submitted.id, { ancestor, submitted, superseded: false });
    },
    onSaveSuperseded(submitted: BoardDocument) {
      // Even a draft that replaced all six arrays still descends from this save.
      const previous = submissions.get(submitted.id);
      if (previous?.submitted === submitted) previous.superseded = true;
    },
    supersededSubmission(id: string) {
      const previous = submissions.get(id);
      return previous?.superseded ? previous.submitted : undefined;
    },
    clearSubmission(id: string) {
      submissions.delete(id);
    },
  };
}
