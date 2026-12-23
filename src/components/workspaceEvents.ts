const mountedShells = new WeakMap<Document, { shells: Set<HTMLElement>; last: HTMLElement | null }>();

export function registerWorkspaceShell(shell: HTMLElement) {
  const doc = shell.ownerDocument;
  if (!doc) return;
  const group = mountedShells.get(doc) ?? { shells: new Set<HTMLElement>(), last: null };
  mountedShells.set(doc, group);
  group.shells.add(shell);
  const activate = () => { group.last = shell; };
  shell.addEventListener('pointerdown', activate, true);
  shell.addEventListener('focusin', activate, true);
  if (shell.contains?.(doc.activeElement)) activate();
  return () => {
    shell.removeEventListener('pointerdown', activate, true);
    shell.removeEventListener('focusin', activate, true);
    group.shells.delete(shell);
    if (group.last === shell) group.last = null;
    if (!group.shells.size) mountedShells.delete(doc);
  };
}

function isDocumentRoot(node: EventTarget | null, doc: Document | null) {
  return !node || node === doc?.defaultView ||
    node === (typeof window !== 'undefined' ? window : null) ||
    node === doc || node === doc?.body || node === doc?.documentElement;
}

export function isEventOwnedByShell(shell: HTMLElement | null, e: Event): boolean {
  if (e.defaultPrevented) return false;
  if (!shell) return true;
  const target = e.target as Node | null;
  const doc = shell.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!isDocumentRoot(target, doc)) {
    return typeof shell.contains === 'function' ? shell.contains(target) : true;
  }
  const active = (doc?.activeElement as Node | null) ?? null;
  if (!isDocumentRoot(active, doc)) {
    return typeof shell.contains === 'function' ? shell.contains(active) : true;
  }
  const group = doc && mountedShells.get(doc);
  return !group || group.shells.size === 1 || group.last === shell;
}

type CompositionSignals = { isComposing?: boolean; keyCode?: number };

export function isComposingEvent(e: CompositionSignals & { nativeEvent?: CompositionSignals }): boolean {
  return e.isComposing || e.keyCode === 229 || e.nativeEvent?.isComposing || e.nativeEvent?.keyCode === 229;
}

export function hasActiveInlineCanvasEditor(shell: HTMLElement | null): boolean {
  return Boolean(shell?.querySelector?.('[data-free-text-editor], .sb-edge-input'));
}

export function hasOpenHoseContextMenu(shell: HTMLElement | null): boolean {
  return Boolean(shell?.querySelector?.('.sb-hose-ctx-menu'));
}

export function hasOpenImageLightbox(shell: HTMLElement | null): boolean {
  return Boolean(shell?.querySelector?.('[data-image-lightbox]'));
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

export function isInteractiveKeyTarget(target: EventTarget | null, shell: HTMLElement | null): boolean {
  const doc = shell?.ownerDocument;
  if (doc && isDocumentRoot(target, doc)) target = doc.activeElement;
  const node = target as Node | null;
  const el = node?.nodeType === 3 ? node.parentElement : target as Element | null;
  return isEditingTarget(target) || !!el?.tagName?.startsWith('HOSE-') || Boolean(el?.closest?.(
    'button, a, summary, [role="button"], [role="link"], [role="tab"], [role="switch"], ' +
    '[role="checkbox"], [role="radio"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], ' +
    '[role="option"], [role="slider"], [role="spinbutton"], [role="textbox"], [role="combobox"], [role="searchbox"]',
  ));
}
