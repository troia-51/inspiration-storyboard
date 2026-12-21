export function isEventOwnedByShell(shell: HTMLElement | null, e: Event): boolean {
  if (e.defaultPrevented) return false;
  if (!shell) return true;
  const target = e.target as Node | null;
  const doc = shell.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const isDocRoot = (node: EventTarget | null) =>
    !node ||
    node === (typeof window !== 'undefined' ? window : null) ||
    node === doc ||
    node === doc?.body ||
    node === doc?.documentElement;

  if (!isDocRoot(target)) {
    return typeof shell.contains === 'function' ? shell.contains(target) : true;
  }
  const active = (doc?.activeElement as Node | null) ?? null;
  if (!isDocRoot(active)) {
    return typeof shell.contains === 'function' ? shell.contains(active) : true;
  }
  return true;
}

export function isEditingTarget(target: EventTarget | null): boolean {
  const node = target as Node | null;
  // Text nodes may belong to a different Obsidian window.
  const el = node?.nodeType === 3 ? node.parentElement : target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    Boolean(el.isContentEditable)
  );
}
