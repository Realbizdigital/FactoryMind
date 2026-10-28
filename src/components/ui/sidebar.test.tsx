import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SidebarProvider, SidebarTrigger, useSidebar } from './sidebar';
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
afterEach(cleanup);
function State() {
  const { state } = useSidebar();
  return <output aria-label="Sidebar state">{state}</output>;
}
it('shares context across split modules and toggles with button and keyboard', () => {
  render(
    <SidebarProvider>
      <SidebarTrigger />
      <State />
    </SidebarProvider>
  );
  expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('expanded');
  fireEvent.click(screen.getByRole('button', { name: 'Toggle Sidebar' }));
  expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('collapsed');
  fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
  expect(screen.getByLabelText('Sidebar state')).toHaveTextContent('expanded');
});
