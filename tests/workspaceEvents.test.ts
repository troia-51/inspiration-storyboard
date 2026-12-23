import { describe, expect, it } from 'vitest';
import { isComposingEvent } from '../src/components/workspaceEvents.ts';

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
