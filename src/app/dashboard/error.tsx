'use client';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
export default function WorkspaceError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <section role="alert" className="mx-auto max-w-lg space-y-4 py-12">
      <h1 className="text-2xl font-semibold">
        This workspace page could not be loaded
      </h1>
      <p className="text-muted-foreground">
        Try again or open another tool. Saved browser reports are retained.
      </p>
      <div className="flex gap-4">
        <Button onClick={reset}>Try again</Button>
        <Link href="/dashboard" className="self-center underline">
          Return to dashboard
        </Link>
      </div>
    </section>
  );
}
