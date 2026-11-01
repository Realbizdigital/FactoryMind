'use client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { kindLabels, type AnalysisRecord } from '@/lib/analysis-history';

export const metricLabels: Record<keyof AnalysisRecord['metrics'], string> = {
  throughput: 'Predicted throughput',
  energy: 'Energy (kWh)',
  ergonomics: 'Ergonomics / 100',
  confidence: 'Confidence (%)',
  goodUnits: 'Planned good units',
  dailyCost: 'Planned daily cost',
};

export function ReportCard({
  record,
  readOnly,
  onToggleReview,
  onDelete,
}: {
  record: AnalysisRecord;
  readOnly: boolean;
  onToggleReview: () => void;
  onDelete: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-lg">{record.title}</CardTitle>
          <span className="text-sm">
            {record.status === 'reviewed' ? 'Reviewed' : 'Awaiting review'}
          </span>
        </div>
        <p className="text-sm text-muted-foreground">
          {kindLabels[record.kind]} -{' '}
          <time dateTime={record.createdAt}>
            {new Date(record.createdAt).toLocaleString()}
          </time>
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="whitespace-pre-wrap break-words text-sm">
          {record.summary}
        </p>
        <dl className="flex flex-wrap gap-4 text-sm">
          {Object.entries(record.metrics).map(([key, value]) => (
            <div key={key}>
              <dt className="text-muted-foreground">
                {metricLabels[key as keyof AnalysisRecord['metrics']]}
              </dt>
              <dd className="font-medium">{value?.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
        {!readOnly && (
          <div className="flex gap-3">
            <Button variant="outline" onClick={onToggleReview}>
              {record.status === 'new' ? 'Mark reviewed' : 'Reopen review'}
            </Button>
            <Button variant="ghost" onClick={onDelete}>
              Delete report
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
