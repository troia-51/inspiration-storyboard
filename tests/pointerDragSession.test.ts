// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePointerDragSession } from '../src/components/canvas/usePointerDragSession';

let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function mount(options?: Parameters<typeof usePointerDragSession>[0]) {
  let session!: ReturnType<typeof usePointerDragSession>;
  function Probe() {
    session = usePointerDragSession(options);
    return null;
  }
  act(() => root.render(createElement(Probe)));
  const target = Object.assign(document.createElement('div'), {
    setPointerCapture: vi.fn(), hasPointerCapture: vi.fn(() => true), releasePointerCapture: vi.fn(),
  });
  const onMove = vi.fn();
  const onEnd = vi.fn();
  const start = (pointerId = 7) => session.start({ pointerId, currentTarget: target }, { onMove, onEnd });
  return { session, target, start, onMove, onEnd };
}

function send(type: string, pointerId = 7, target: EventTarget = window) {
  const event = new PointerEvent(type, { pointerId, clientX: 42 });
  target.dispatchEvent(event);
  return event;
}

describe('usePointerDragSession', () => {
  it('forwards moves and finishes with the release event after releasing capture', () => {
    const { session, target, start, onMove, onEnd } = mount();
    expect(session.isActive()).toBe(false);
    start();
    expect(session.isActive()).toBe(true);
    expect(target.setPointerCapture).toHaveBeenCalledWith(7);
    const move = send('pointermove');
    expect(onMove).toHaveBeenCalledWith(move);
    const up = send('pointerup');
    expect(onEnd).toHaveBeenCalledWith(up);
    expect(target.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(session.isActive()).toBe(false);
    send('pointermove');
    send('pointerup');
    expect(onMove).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it.each(['pointercancel', 'blur', 'lostpointercapture'])('aborts on %s and ignores a late release', reason => {
    const { session, target, start, onMove, onEnd } = mount();
    start();
    if (reason === 'blur') window.dispatchEvent(new Event('blur'));
    else send(reason, 7, reason === 'lostpointercapture' ? target : window);
    expect(session.isActive()).toBe(false);
    expect(onEnd).toHaveBeenCalledWith(null);
    expect(target.releasePointerCapture).toHaveBeenCalledWith(7);
    send('pointermove');
    send('pointerup');
    expect(onMove).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledOnce();
  });

  it('keeps node capture implicit, survives blur and accepts a cancel without a pointer ID', () => {
    const { session, target, start, onEnd } = mount({
      cancelOnBlur: false, releaseCapture: false, allowMissingCancelId: true,
    });
    start();
    window.dispatchEvent(new Event('blur'));
    expect(session.isActive()).toBe(true);
    target.dispatchEvent(new Event('lostpointercapture'));
    expect(onEnd).toHaveBeenCalledWith(null);
    expect(target.releasePointerCapture).not.toHaveBeenCalled();
  });

  it('ignores every event from another pointer', () => {
    const { session, target, start, onMove, onEnd } = mount();
    start();
    send('pointermove', 8);
    send('pointerup', 8);
    send('pointercancel', 8);
    send('lostpointercapture', 8, target);
    expect(onMove).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(session.isActive()).toBe(true);
    const up = send('pointerup');
    expect(onEnd).toHaveBeenCalledWith(up);
  });

  it('rejects overlapping drags but accepts a new drag after release', () => {
    const { target, start, onEnd } = mount();
    expect(start()).toBe(true);
    expect(start(8)).toBe(false);
    expect(target.setPointerCapture).toHaveBeenCalledOnce();
    const first = send('pointerup');
    expect(start(8)).toBe(true);
    const second = send('pointerup', 8);
    expect(onEnd.mock.calls).toEqual([[first], [second]]);
  });

  it('cleans up once even if releasing capture triggers cancellation and abort repeats', () => {
    const { session, target, start, onEnd } = mount();
    target.releasePointerCapture.mockImplementation(() => send('lostpointercapture', 7, target));
    start();
    session.abort();
    session.abort();
    send('pointercancel');
    expect(target.releasePointerCapture).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenCalledWith(null);
  });

  it('still delivers window events when capture and release throw', () => {
    const { session, target, start, onMove, onEnd } = mount();
    const fail = () => { throw new DOMException('Pointer expired', 'NotFoundError'); };
    target.setPointerCapture.mockImplementation(fail);
    target.releasePointerCapture.mockImplementation(fail);
    start();
    send('pointermove');
    const up = send('pointerup');
    expect(onMove).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenCalledWith(up);
    expect(session.isActive()).toBe(false);
  });

  it('aborts on unmount and detaches both window and capture listeners', () => {
    const { session, target, start, onMove, onEnd } = mount();
    start();
    act(() => root.render(null));
    expect(session.isActive()).toBe(false);
    expect(target.releasePointerCapture).toHaveBeenCalledWith(7);
    send('pointermove');
    send('pointerup');
    send('lostpointercapture', 7, target);
    expect(onMove).not.toHaveBeenCalled();
    expect(onEnd.mock.calls).toEqual([[null]]);
  });
});
