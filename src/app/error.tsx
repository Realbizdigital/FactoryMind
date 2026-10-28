'use client';
import { Button } from '@/components/ui/button';
export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto max-w-xl space-y-4 p-8">
      <h1 className="text-2xl font-bold">This page could not be loaded</h1>
      <p role="alert">
        Try again. If the problem continues, contact the server operator. Your
        saved records remain on their selected storage destination.
      </p>
      <Button onClick={reset}>Try again</Button>
      <a className="block underline" href="/dashboard">
        Return to dashboard
      </a>
    </main>
  );
}
