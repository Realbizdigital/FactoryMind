import '@testing-library/jest-dom/vitest';

// jsdom has no layout engine; Radix observes checkbox sizes on mount.
import { vi } from 'vitest';
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
);
