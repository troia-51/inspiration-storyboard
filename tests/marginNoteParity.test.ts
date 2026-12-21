// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultWebAdapter } from '../src/api/storageAdapter';
import { JudgmentNoteView } from '../src/components/NoteCard';
import { buildPublicSnapshot } from '../src/core/publishFilter';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { addJudgmentNote, deleteNode, setItemVerdict, setNodeVerdict, updateJudgmentNote } from '../src/core/store';
import { parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { isVerdict, validateBoardDocument, type BoardDocument, type Verdict } from '../src/core/types';
import { restoreDeletion } from '../src/core/undoHistory';
import { boardWithIds, memoryVault, site } from './propertyFixtures';

const path = 'Storyboard/Desk.storyboard.md';
const note = { id: 'pink', x: 400, y: 0, width: 250, sourceItemId: 'post', text: 'First take' };
function board(): BoardDocument {
  return {
    ...boardWithIds('post'), judgmentNotes: [{ ...note }],
    connections: [{ id: 'link', fromId: 'post', toId: 'pink' }],
  };
}

function parse(markdown: string) {
  const parsed = parseBoardFromMarkdown(markdown);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.board;
}

describe('Margin note verdicts', () => {
  it('accepts legacy notes and only the three supported marks on notes and sources', () => {
    const initial = board();
    expect(validateBoardDocument(initial)).toBe(true);
    for (const verdict of ['none', 'keep', 'reject', 'maybe', '', 0, null, false, {}]) {
      const valid = verdict === 'none' || verdict === 'keep' || verdict === 'reject';
      expect(isVerdict(verdict)).toBe(valid);
      expect(validateBoardDocument({ ...initial, judgmentNotes: [{ ...note, verdict }] })).toBe(valid);
      expect(validateBoardDocument({ ...initial, items: [{ ...initial.items[0], verdict }] })).toBe(valid);
      if (!valid) {
        expect(setNodeVerdict(initial, 'post', verdict as Verdict)).toBe(initial);
        expect(setNodeVerdict(initial, 'pink', verdict as Verdict)).toBe(initial);
        expect(addJudgmentNote(initial, { ...note, id: 'bad', verdict: verdict as Verdict })).toBe(initial);
      }
    }
    const explicit = { ...initial, judgmentNotes: [{ ...note, verdict: 'none' as const }] };
    expect(setNodeVerdict(explicit, 'pink', 'none').judgmentNotes[0]).not.toHaveProperty('verdict');
    expect(setNodeVerdict(initial, 'missing', 'keep')).toBe(initial);
    expect(setItemVerdict(initial, 'pink', 'keep')).toBe(initial);
  });

  it('keeps marks independent, restores the marked note with its edge and clears back to legacy shape', () => {
    const initial = board();
    const marked = setNodeVerdict(setNodeVerdict(initial, 'post', 'reject'), 'pink', 'keep');
    expect(marked.items[0].verdict).toBe('reject');
    expect(marked.judgmentNotes[0]).toEqual({ ...note, verdict: 'keep' });
    const restored = restoreDeletion(deleteNode(marked, 'pink'), marked, { kind: 'note', id: 'pink' });
    expect(restored.judgmentNotes).toEqual(marked.judgmentNotes);
    expect(restored.connections).toEqual(initial.connections);
    const cleared = setNodeVerdict(setNodeVerdict(restored, 'post', 'none'), 'pink', 'none');
    expect(cleared.items[0].verdict).toBe('none');
    expect(cleared.judgmentNotes[0]).not.toHaveProperty('verdict');
    expect(initial).toEqual(board());
  });

  it.each(['keep', 'reject', 'none'] as const)('round-trips %s in Board Data and indexes only visible marks', verdict => {
    const initial = { ...board(), judgmentNotes: [{ ...note, verdict }] };
    const raw = serializeAndValidateBoardToMarkdown(initial);
    const suffix = verdict === 'none' ? '' : ' · ' + verdict;
    expect(raw).toContain('## Margin Notes\n- First take' + suffix + '\n');
    expect(raw.split('## Board Data')[1].split('"judgmentNotes"')[1]).toContain('"verdict": "' + verdict + '"');
    const parsed = parse(raw);
    expect(parsed).toEqual(initial);
    expect(validateBoardDocument(parsed)).toBe(true);
    const published = buildPublicSnapshot(site, [initial]).snapshot.boards[0];
    if (verdict === 'none') expect(published.judgmentNotes[0]).not.toHaveProperty('verdict');
    else expect(published.judgmentNotes).toEqual(initial.judgmentNotes);
    expect(validateBoardDocument(published)).toBe(true);
  });

  it.each([true, false])('merges edits in two VaultAdapter panes when the mark is saved first: %s', async markFirst => {
    const vault = memoryVault(path, board());
    for (const verdict of ['keep', 'none'] as const) {
      const a = vault.pane(), b = vault.pane();
      const baseA = (await a.loadWorkspace()).boards[0];
      const baseB = (await b.loadWorkspace()).boards[0];
      const text = verdict === 'keep' ? 'Edited' : 'Edited again';
      const mark = () => a.saveBoard(setNodeVerdict(baseA, 'pink', verdict));
      const edit = () => b.saveBoard(updateJudgmentNote(baseB, 'pink', text));
      for (const save of markFirst ? [mark, edit] : [edit, mark]) await save();
      const saved = parse(vault.files.get(path)!);
      expect(saved.judgmentNotes[0]).toStrictEqual(verdict === 'none' ? { ...note, text } : { ...note, text, verdict });
      expect(saved.connections).toEqual(baseA.connections);
    }
  });
});

describe('Margin note actions', () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function mount(initial = board(), singleFileMode = false) {
    const vault = memoryVault(path, initial);
    const adapter = vault.pane();
    await act(async () => root.render(createElement(App, {
      adapter, disableHashSync: true, singleFileMode,
    })));
    return () => parse(vault.files.get(path)!);
  }

  function one(selector: string) {
    const matches = host.querySelectorAll<HTMLElement>(selector);
    expect(matches.length, selector).toBe(1);
    return matches[0];
  }
  const card = 'aside.sb-peel-card[data-node-id="pink"][data-card-kind="judgment-note"]';
  const inspector = '[data-note-inspector]';
  const corner = '.sb-judgment-del.sb-peel-corner[data-note-peel="pink"]';
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const click = (selector: string, detail = 1) => act(async () => {
    one(selector).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));
  });
  const pointer = (target: EventTarget, type: string, clientX = 300, pointerId = 1) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId, isPrimary: true, button: 0, clientX, clientY: 40,
    }));
  });
  const key = (key: string, metaKey = false) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, metaKey }));
  });

  async function renderActions() {
    const remove = vi.fn(), mark = vi.fn();
    const show = (id: string) => act(async () => root.render(createElement(JudgmentNoteView, {
      note: { ...note, id }, editable: true, onDelete: remove, onSetVerdict: mark,
    })));
    await show(note.id);
    return { show, remove, mark };
  }

  it('requires a left peel or keyboard activation, then ⌘Z restores the mark and link on disk', async () => {
    const initial = setNodeVerdict(board(), 'pink', 'keep');
    const saved = await mount(initial);
    vi.spyOn(one(card), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 140));
    expect(one(corner).getAttribute('aria-label')).toBe('Delete margin note');
    expect(one(corner).hasAttribute('data-source-peel')).toBe(false);
    expect(one(card + ' .sb-highlight-sticker').textContent).toContain('KEY');
    await pointer(one(corner), 'pointerdown');
    await pointer(window, 'pointerup');
    await click(corner);
    expect(host.querySelector(inspector)).toBeNull();
    const thresholdX = 300 - 500 * 0.65 * 0.52;
    for (const [x, end] of [[400, 'pointerup'], [thresholdX + 1, 'pointerup'], [100, 'pointercancel']] as const) {
      await pointer(one(corner), 'pointerdown');
      await pointer(window, 'pointermove', x);
      await pointer(window, end, x);
      await advance(200);
      expect(saved().judgmentNotes).toEqual(initial.judgmentNotes);
    }
    expect(host.querySelector('.is-peeling, .is-dragging')).toBeNull();

    await pointer(one(corner), 'pointerdown');
    await pointer(window, 'pointermove', thresholdX);
    expect(one(card + ' .sb-source-peel-body').style.clipPath).toContain('polygon');
    one('.sb-peel-underlay.is-ready');
    one('.sb-peel-flap-svg .sb-peel-shadow');
    expect(host.querySelector('[data-note-open="pink"]')).toBeNull();
    await pointer(window, 'pointerup', thresholdX, 2);
    one(card + '.is-peeling');
    await pointer(window, 'pointerup', thresholdX);
    await advance(169);
    one('.sb-note-unit.is-peeling-out');
    expect(saved().judgmentNotes).toHaveLength(1);
    await advance(1);
    expect(host.querySelector(card)).toBeNull();
    expect(saved().judgmentNotes).toEqual([]);
    expect(saved().connections).toEqual([]);
    await key('z', true);
    expect(one(card).dataset.verdict).toBe('keep');
    expect(saved().judgmentNotes).toEqual(initial.judgmentNotes);
    expect(saved().connections).toEqual(initial.connections);

    await click(corner, 0);
    expect(saved().judgmentNotes).toEqual([]);
    await key('z', true);
    expect(saved().judgmentNotes).toEqual(initial.judgmentNotes);
    expect(saved().connections).toEqual(initial.connections);
  });

  it('cancels unfinished peels and holds when leaving Select', async () => {
    const saved = await mount();
    for (const selector of [corner, '[data-note-plunger="pink"]']) {
      await pointer(one(selector), 'pointerdown');
      await pointer(window, 'pointermove', 100);
      await key('p');
      expect(host.querySelector('[data-note-peel], [data-note-plunger], .is-peeling')).toBeNull();
      await advance(500);
      await pointer(window, 'pointerup', 100);
      await advance(200);
      expect(saved().judgmentNotes).toEqual([note]);
      await key('v');
      one(selector);
    }
  });

  it('still handles a press and a peel when capture and release throw NotFoundError', async () => {
    const { remove, mark } = await renderActions();
    const inactive = () => { throw new DOMException('Inactive pointer', 'NotFoundError'); };
    const setPointerCapture = vi.fn(inactive), releasePointerCapture = vi.fn(inactive);
    const plunger = '[data-note-plunger]';
    for (const button of [one(plunger), one(corner)]) {
      Object.assign(button, { setPointerCapture, releasePointerCapture });
    }
    await pointer(one(plunger), 'pointerdown');
    await pointer(window, 'pointerup');
    expect(mark.mock.calls).toEqual([['keep']]);
    await click(plunger);
    expect(mark).toHaveBeenCalledOnce();
    await pointer(one(corner), 'pointerdown', 300, 2);
    await pointer(window, 'pointermove', 100, 2);
    await pointer(window, 'pointerup', 100, 2);
    await advance(200);
    expect(remove).toHaveBeenCalledOnce();
    expect(setPointerCapture.mock.calls).toEqual([[1], [2]]);
    expect(releasePointerCapture.mock.calls).toEqual([[1], [2]]);
  });

  const interruptions = ['lostpointercapture', 'blur', 'pointercancel', 'card change'] as const;
  async function interrupt(reason: typeof interruptions[number], button: HTMLElement, show: (id: string) => Promise<void>) {
    if (reason === 'card change') await show('next');
    else if (reason === 'blur') await act(async () => { window.dispatchEvent(new Event('blur')); });
    else await pointer(button, reason);
  }

  it.each(interruptions)('cancels a ready peel on %s and allows a new peel', async reason => {
    const { show, remove } = await renderActions();
    const button = one(corner);
    button.releasePointerCapture = vi.fn();
    await pointer(button, 'pointerdown');
    await pointer(window, 'pointermove', 100);
    await pointer(button, 'lostpointercapture', 100, 2);
    one('.sb-peel-underlay.is-ready');
    await interrupt(reason, button, show);
    expect(button.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(host.querySelector('.is-peeling')).toBeNull();
    await pointer(window, 'pointerup', 100);
    await advance(200);
    expect(remove).not.toHaveBeenCalled();

    await pointer(one('[data-note-peel]'), 'pointerdown');
    await pointer(window, 'pointermove', 100);
    await pointer(window, 'pointerup', 100);
    await advance(200);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('drops the pending peel animation and deletion when the card changes during release', async () => {
    const { show, remove } = await renderActions();
    await pointer(one(corner), 'pointerdown');
    await pointer(window, 'pointermove', 100);
    await pointer(window, 'pointerup', 100);
    one('.sb-note-unit.is-peeling-out');
    await show('next');
    expect(host.querySelector('.is-peeling')).toBeNull();
    await advance(200);
    expect(remove).not.toHaveBeenCalled();
    await click('[data-note-peel="next"]', 0);
    expect(remove).toHaveBeenCalledOnce();
  });

  it.each(interruptions)('cancels a hold on %s without a tap or reject and allows a new press', async reason => {
    const { show, mark } = await renderActions();
    const plunger = '[data-note-plunger]';
    const button = one(plunger);
    button.releasePointerCapture = vi.fn();
    await pointer(button, 'pointerdown');
    await advance(200);
    await pointer(button, 'lostpointercapture', 300, 2);
    one('.is-holding .sb-plunger-charge');
    await interrupt(reason, button, show);
    expect(button.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(host.querySelector('.is-holding, .sb-plunger-charge')).toBeNull();
    await advance(500);
    await pointer(window, 'pointerup');
    await act(async () => {
      one(plunger).dispatchEvent(new PointerEvent('click', { bubbles: true, pointerId: 1, detail: 1 }));
    });
    expect(mark).not.toHaveBeenCalled();

    await pointer(one(plunger), 'pointerdown');
    await pointer(window, 'pointerup');
    await click(plunger);
    expect(mark.mock.calls).toEqual([['keep']]);
    await click(plunger, 0);
    expect(mark).toHaveBeenCalledTimes(2);
  });

  it('never shows a negative charge when the first frame predates the press', async () => {
    await renderActions();
    vi.spyOn(performance, 'now').mockReturnValue(25);
    await pointer(one('[data-note-plunger]'), 'pointerdown');
    await advance(16);
    expect(one('.sb-plunger-charge').style.transform).toMatch(/^scaleY\(0(?:\.0+)?\)$/);
  });

  it('mirrors edits and shrinkage immediately without measuring or scheduling a collapse frame', async () => {
    const observer = vi.fn();
    vi.stubGlobal('ResizeObserver', observer);
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get');
    const frame = vi.spyOn(globalThis, 'requestAnimationFrame');
    for (const text of [note.text, 'First line\n  <second> & third\n\n', 'Short', '']) {
      await act(async () => root.render(createElement(JudgmentNoteView, {
        note: { ...note, text }, editable: true, onChangeText: vi.fn(),
      })));
      const area = one('.sb-judgment-grow > textarea.sb-judgment-input') as HTMLTextAreaElement;
      const mirror = one('.sb-judgment-grow > .sb-judgment-mirror[aria-hidden="true"]');
      expect(mirror.textContent).toBe(text);
      expect(area.value).toBe(text);
      expect(area.style.height).toBe('');
      await advance(32);
      expect(area.style.height).toBe('');
    }
    expect(observer).not.toHaveBeenCalled();
    expect(height).not.toHaveBeenCalled();
    expect(frame).not.toHaveBeenCalled();
  });

  it.each([card, inspector])('taps to highlight and clear, holds to reject, and saves from %s', async scope => {
    const saved = await mount();
    const plunger = scope + ' [data-note-plunger="pink"][data-verdict-plunger="pink"]';
    one('[data-source-plunger="post"][data-verdict-plunger="post"]');
    if (scope === inspector) {
      await click(card);
      one(plunger + '.sb-modal-plunger.is-always-visible');
    }
    expect(one(plunger).hasAttribute('data-source-plunger')).toBe(false);
    const check = (verdict: Verdict) => {
      expect(one(card).dataset.verdict).toBe(verdict);
      expect(one(scope).dataset.verdict).toBe(verdict);
      const stored = saved();
      if (verdict === 'none') expect(stored.judgmentNotes[0]).not.toHaveProperty('verdict');
      else expect(stored.judgmentNotes[0].verdict).toBe(verdict);
      expect(stored.items[0].verdict).toBe('none');
    };
    check('none');
    for (const verdict of ['keep', 'none', 'reject'] as const) {
      await pointer(one(plunger), 'pointerdown');
      if (verdict === 'reject') {
        await advance(460);
        check('reject');
      }
      await pointer(window, 'pointerup');
      await click(plunger);
      check(verdict);
    }
    one(card + '.is-reject .sb-reject-cross');
    expect(host.querySelector(card + ' .sb-highlight-ring')).toBeNull();
    if (scope === card) expect(host.querySelector(inspector)).toBeNull();
  });

  it('focuses once and keeps the edge stable until the inspector closes without measuring the textarea', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get');
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(175);
    const saved = await mount(board(), true);
    const area = one('.sb-judgment-input');
    await advance(350);
    expect(height).not.toHaveBeenCalled();

    const stage = vi.spyOn(one('.sb-canvas-stage'), 'getBoundingClientRect');
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, 'focus');
    await pointer(area, 'pointerdown');
    expect(stage).toHaveBeenCalled();
    stage.mockClear();
    await pointer(window, 'pointerup');
    expect(stage).not.toHaveBeenCalled();
    const input = one('.sb-note-inspector-input');
    expect(document.activeElement === input).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
    const wrapper = vi.spyOn(one('[data-node-wrapper="pink"]'), 'offsetHeight', 'get');
    const pathBeforeTyping = one('.sb-edge-path').getAttribute('d');
    for (const value of ['Long\ntext\nwith\nline breaks', 'Shorter']) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(one(card + ' .sb-judgment-mirror').textContent).toBe(value);
    }
    expect(wrapper).not.toHaveBeenCalled();
    expect(one('.sb-edge-path').getAttribute('d')).toBe(pathBeforeTyping);
    expect(height).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
    await advance(400);
    expect(height).not.toHaveBeenCalled();
    expect(area.style.height).toBe('');
    expect(saved().judgmentNotes[0].text).toBe('Shorter');
    wrapper.mockReturnValue(95);
    await key('Escape');
    expect(one('.sb-edge-path').getAttribute('d')).not.toBe(pathBeforeTyping);
  });

  it('shows a read-only published mark and opens the first source clicked after a cancelled drag', async () => {
    const { snapshot } = buildPublicSnapshot(site, [setNodeVerdict(board(), 'pink', 'keep')]);
    const adapter = { ...defaultWebAdapter, loadWorkspace: async () => snapshot };
    await act(async () => root.render(createElement(App, { adapter, disableHashSync: true })));
    one(card + '.is-keep .sb-highlight-ring');
    await click(card);
    expect(one(inspector).dataset.verdict).toBe('keep');
    expect(host.querySelector('[data-note-peel], [data-verdict-plunger], [data-note-remove], textarea, .sb-judgment-mirror')).toBeNull();
    await key('Escape');
    // A cancelled drag need not generate a click. The next source press must still open the drawer.
    await pointer(one(card), 'pointerdown');
    await pointer(window, 'pointercancel');
    const source = '[data-node-id="post"]';
    await pointer(one(source), 'pointerdown');
    await pointer(window, 'pointerup');
    await click(source);
    one('[data-evidence-drawer]');
  });
});
