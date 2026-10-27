'use client';

import { ErgonomicsAnalysisForm } from '@/components/dashboard/ergonomics-form';

export default function ErgonomicsPage() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">
          Ergonomics Video Analysis
        </h1>
        <p className="text-muted-foreground">
          Upload a pre-recorded workstation video to identify and mitigate
          ergonomic risks for operators.
        </p>
      </div>
      <ErgonomicsAnalysisForm />
    </div>
  );
}
