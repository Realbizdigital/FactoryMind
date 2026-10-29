import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Carousel, CarouselNext, CarouselPrevious } from './carousel';
const state = vi.hoisted(() => ({
  previous: false,
  next: true,
  listeners: new Map<string, () => void>(),
}));
vi.mock('embla-carousel-react', () => ({
  default: () => [
    () => {},
    {
      canScrollPrev: () => state.previous,
      canScrollNext: () => state.next,
      on: (event: string, callback: () => void) => {
        state.listeners.set(event, callback);
      },
      off: (event: string) => {
        state.listeners.delete(event);
      },
      scrollPrev: () => {},
      scrollNext: () => {},
    },
  ],
}));
afterEach(() => {
  cleanup();
  state.listeners.clear();
  state.previous = false;
  state.next = true;
});
it('tracks scroll capability and removes both selection and reinitialization listeners', () => {
  const view = render(
    <Carousel>
      <CarouselPrevious />
      <CarouselNext />
    </Carousel>
  );
  expect(screen.getByRole('button', { name: 'Previous slide' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Next slide' })).toBeEnabled();
  act(() => {
    state.previous = true;
    state.next = false;
    state.listeners.get('select')?.();
  });
  expect(screen.getByRole('button', { name: 'Previous slide' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Next slide' })).toBeDisabled();
  view.unmount();
  expect(state.listeners.size).toBe(0);
});
