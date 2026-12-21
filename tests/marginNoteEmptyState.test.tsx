// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import * as rubberHose from '../src/core/rubberHoseBridge';
import { parseBoardFromMarkdown, serializeAndValidateBoardToMarkdown } from '../src/core/storyboardMarkdown';
import { validateBoardDocument } from '../src/core/types';
import { boardWithIds, memoryVault } from './propertyFixtures';

const path = 'Storyboard/Desk.storyboard.md';
const addNote = '[aria-label="Add margin note"]';
const placeholder = 'Write your take, trade-off, or next test...';
const pink = (text: string) => ({ id: 'pink', x: 400, y: 0, width: 260, text });
const withNote = (text: string) => ({ ...boardWithIds(), judgmentNotes: [pink(text)] });

function parse(markdown: string) {
  const result = parseBoardFromMarkdown(markdown);
  if (!result.ok) throw new Error(result.error);
  expect(result.warnings).toEqual([]);
  return result.board;
}

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(rubberHose, 'loadAllRubberHoseControls').mockResolvedValue([]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(vault = memoryVault(path, boardWithIds())) {
  await act(async () => root.render(<App adapter={vault.pane()} disableHashSync />));
  one('.sb-app-shell');
  return () => parse(vault.files.get(path)!);
}

function one<T extends HTMLElement = HTMLElement>(selector: string) {
  const nodes = host.querySelectorAll<T>(selector);
  expect(nodes.length, selector).toBe(1);
  return nodes[0];
}
const card = () => one<HTMLTextAreaElement>('.sb-judgment-input');
const editor = () => one<HTMLTextAreaElement>('[data-note-inspector] .sb-note-inspector-input');
const click = (selector: string) => act(async () => one(selector).click());
const debounce = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
async function key(key: string, mods: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event.defaultPrevented;
}
const type = (text: string) => act(async () => {
  const input = editor();
  // Insert at the current selection so typing cannot silently replace a pre-filled prompt.
  const value = input.value.slice(0, input.selectionStart) + text + input.value.slice(input.selectionEnd);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('Margin Note empty state', () => {
  it.each(['toolbar', 'N'])('creates and saves an empty note via %s', async via => {
    const saved = await mount();
    if (via === 'toolbar') await click(addNote);
    else {
      one('.sb-app-shell').focus();
      expect(await key('n')).toBe(true);
    }
    const notes = saved().judgmentNotes;
    expect(notes).toHaveLength(1);
    expect(notes[0].text).toBe('');
  });

  it('leaves Cmd+N and Ctrl+N to Obsidian without creating notes', async () => {
    const saved = await mount();
    one('.sb-app-shell').focus();
    expect(await key('n', { metaKey: true })).toBe(false);
    expect(await key('n', { ctrlKey: true })).toBe(false);
    expect(saved().judgmentNotes).toEqual([]);
  });

  it('focuses the new note and shows only the typed text in the inspector and on the canvas', async () => {
    await mount();
    await click(addNote);
    await click('.sb-judgment-input');
    expect(document.activeElement === editor()).toBe(true);
    expect(editor().placeholder).toBe(placeholder);
    expect(card().placeholder).toBe(placeholder);
    const values = () => ({ inspector: editor().value, canvas: card().value });
    expect.soft(values()).toEqual({ inspector: '', canvas: '' });
    await type('My real take');
    expect(values()).toEqual({ inspector: 'My real take', canvas: 'My real take' });
  });

  it('round-trips an empty note through validated storyboard Markdown', () => {
    const board = withNote('');
    expect(validateBoardDocument(board)).toBe(true);
    expect(parse(serializeAndValidateBoardToMarkdown(board)).judgmentNotes).toEqual([pink('')]);
  });

  it('saves an empty note to the vault, reopens it, saves an edit and undoes a peel deletion', async () => {
    const vault = memoryVault(path, withNote('First take'));
    const saved = await mount(vault);
    async function peelAndUndo(text: string) {
      await click('[data-note-peel="pink"]');
      expect(host.querySelector('[data-node-id="pink"]')).toBeNull();
      expect(saved().judgmentNotes).toEqual([]);
      expect(await key('z', { metaKey: true })).toBe(true);
      expect(card().value).toBe(text);
      expect(saved().judgmentNotes).toEqual([pink(text)]);
      expect(host.querySelector('.sb-toast-error')).toBeNull();
    }

    await click('.sb-judgment-input');
    editor().select();
    await type('');
    await debounce();
    expect(host.querySelector('.sb-toast-error')).toBeNull();
    expect(saved().judgmentNotes).toEqual([pink('')]);

    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(vault);
    expect(card().value).toBe('');
    await click('.sb-judgment-input');
    expect(editor().value).toBe('');
    await key('Escape');
    await peelAndUndo('');

    await click('.sb-judgment-input');
    await type('My real take');
    await debounce();
    expect(saved().judgmentNotes).toEqual([pink('My real take')]);
    await key('Escape');
    await peelAndUndo('My real take');
  });

  it.each(['First take', ''])('preserves %j when duplicating a note with Copy and Paste', async text => {
    const saved = await mount(memoryVault(path, withNote(text)));
    let clipboard = 'Unrelated text';
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async value => { clipboard = value; });
    vi.spyOn(navigator.clipboard, 'readText').mockImplementation(async () => clipboard);
    for (const action of ['copy', 'paste']) {
      await act(async () => {
        card().dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }));
      });
      await click(`[data-note-ctx-action="${action}"]`);
    }
    const notes = saved().judgmentNotes;
    expect(notes.map(note => note.text)).toEqual([text, text]);
    const copy = notes.find(note => note.id !== 'pink')!;
    expect(one<HTMLTextAreaElement>(`[data-node-id="${copy.id}"] .sb-judgment-input`).value).toBe(text);
  });
});

describe('NoteInspector accessibility in Obsidian', () => {
  it.each([
    { id: 'pink', name: 'Edit note text' },
    { id: 'blue', name: 'Edit AI commentary' },
  ])('exposes $name without an aria-label tooltip', async ({ id, name }) => {
    const board = boardWithIds('post');
    board.judgmentNotes.push(pink(''));
    board.aiNotes.push({
      id: 'blue', x: 0, y: 400, width: 300, sourceItemId: 'post', commentary: 'First read',
      breakdown: { sourceKind: 'other', keyTakeaway: 'Idea', tradeoff: 'Cost', whenToUse: 'Now' },
    });
    await mount(memoryVault(path, board));
    await click(`[data-node-id="${id}"]`);
    if (id === 'blue') await click('button[aria-label="Edit AI commentary"]');
    const input = editor();
    const labelId = input.getAttribute('aria-labelledby');
    const label = labelId ? document.getElementById(labelId) : null;
    expect({
      ariaLabel: input.getAttribute('aria-label'),
      hasTooltip: input.closest('[aria-label]') !== null,
      hiddenName: label?.matches('[data-note-inspector] .sb-sr-only') ? label.textContent : null,
    }).toEqual({ ariaLabel: null, hasTooltip: false, hiddenName: name });
  });
});
