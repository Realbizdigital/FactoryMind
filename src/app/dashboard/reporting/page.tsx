'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FileText } from 'lucide-react';

export default function ReportingPage() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">
          Analytics & Reporting
        </h1>
        <p className="text-muted-foreground">
          Historical trend analysis, energy usage, and ergonomic scorecards.
        </p>
      </div>

      <Card className="flex items-center justify-center min-h-[400px]">
        <div className="text-center text-muted-foreground">
          <FileText className="mx-auto h-12 w-12" />
          <p className="mt-4">
            Reporting and analytics features will be displayed here.
          </p>
          <p className="text-sm">
            Coming soon: Historical trend charts, downloadable reports, and
            more.
          </p>
        </div>
      </Card>
    </div>
  );
}
