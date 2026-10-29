import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useIsMobile } from './use-mobile';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('subscribes to viewport changes and cleans up its media listener', () => {
  let matches = false;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return matches;
    },
    addEventListener: (_: string, callback: () => void) =>
      listeners.add(callback),
    removeEventListener: (_: string, callback: () => void) =>
      listeners.delete(callback),
  }));
  const view = renderHook(() => useIsMobile());
  expect(view.result.current).toBe(false);
  act(() => {
    matches = true;
    listeners.forEach((callback) => callback());
  });
  expect(view.result.current).toBe(true);
  view.unmount();
  expect(listeners.size).toBe(0);
});
