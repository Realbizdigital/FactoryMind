import { type ReactNode } from 'react';
import { AccountLink } from '@/components/dashboard/account';
import AppSidebar from '@/components/layout/sidebar';
import Link from 'next/link';
import {
  SidebarProvider,
  SidebarInset,
  SidebarTrigger,
} from '@/components/ui/sidebar';

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <a
          href="#workspace-content"
          className="sr-only focus:not-sr-only focus:p-3"
        >
          Skip to workspace content
        </a>
        <header className="flex flex-wrap items-center gap-3 border-b px-4 py-3 print:hidden">
          <SidebarTrigger />
          <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium">
            Simulation workspace
          </span>
          <span className="text-xs text-muted-foreground">
            No production hardware connected
          </span>
          <nav
            aria-label="Workspace shortcuts"
            className="ml-auto flex gap-4 text-sm"
          >
            <AccountLink />
            <Link className="underline" href="/dashboard/workspace">
              Server workspace
            </Link>
            <Link className="underline" href="/dashboard/planning">
              Plan capacity
            </Link>
            <Link className="underline" href="/dashboard/reporting">
              Saved reports
            </Link>
          </nav>
        </header>
        <main
          id="workspace-content"
          tabIndex={-1}
          className="min-w-0 p-4 sm:p-6 lg:p-8 min-h-screen print:min-h-0 print:p-0"
        >
          {children}
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}
