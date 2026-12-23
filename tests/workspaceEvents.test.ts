// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  hasActiveInlineCanvasEditor, hasOpenHoseContextMenu, hasOpenImageLightbox, isComposingEvent,
} from '../src/components/workspaceEvents.ts';

describe('workspace DOM boundaries', () => {
  it.each([
    ['<div data-free-text-editor></div>', hasActiveInlineCanvasEditor],
    ['<input class="sb-edge-input">', hasActiveInlineCanvasEditor],
    ['<div class="sb-hose-ctx-menu"></div>', hasOpenHoseContextMenu],
    ['<div data-image-lightbox></div>', hasOpenImageLightbox],
  ] as const)('detects %s only in its own shell', (markup, matches) => {
    const shell = document.createElement('div');
    const sibling = document.createElement('div');
    const pane = document.createElement('section');
    pane.innerHTML = markup;
    sibling.append(pane);
    document.body.append(shell, sibling);
    try {
      expect(matches(null)).toBe(false);
      expect(matches(shell)).toBe(false);
      expect(matches(sibling)).toBe(true);
      shell.append(pane);
      expect(matches(sibling)).toBe(false);
      for (const predicate of [hasActiveInlineCanvasEditor, hasOpenHoseContextMenu, hasOpenImageLightbox]) {
        expect(predicate(shell)).toBe(predicate === matches);
      }
    } finally {
      shell.remove();
      sibling.remove();
    }
  });
});

describe('isComposingEvent', () => {
  const normalKey = { isComposing: false, keyCode: 13 };

  const composingKeys = [
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ];

  it.each(composingKeys)('detects composition on a DOM event with %o', event => {
    expect(isComposingEvent(event)).toBe(true);
  });

  it.each(composingKeys)('detects composition on a synthetic event with %o', event => {
    expect(isComposingEvent({ ...event, nativeEvent: normalKey })).toBe(true);
  });

  it.each(composingKeys)('honours nativeEvent %o even when the wrapper reports false', nativeEvent => {
    expect(isComposingEvent({ ...normalKey, nativeEvent })).toBe(true);
  });

  it('returns false for a normal DOM key', () => {
    expect(isComposingEvent(normalKey)).toBe(false);
  });

  it('returns false for a normal synthetic key', () => {
    expect(isComposingEvent({ keyCode: 13, nativeEvent: normalKey })).toBe(false);
  });
});
