'use client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { kindLabels } from '@/lib/analysis-history';
const selectStyle = 'h-10 w-full rounded-md border bg-background px-3 text-sm';
export type ReportFilterValues = {
  kind: string;
  status: string;
  search: string;
  since: string;
  until: string;
};
export const emptyFilters: ReportFilterValues = {
  kind: '',
  status: '',
  search: '',
  since: '',
  until: '',
};
export function ReportFilters({
  filters,
  onChange,
}: {
  filters: ReportFilterValues;
  onChange: (next: ReportFilterValues) => void;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <div>
        <Label htmlFor="report-search">Search reports</Label>
        <Input
          id="report-search"
          value={filters.search}
          onChange={(event) =>
            onChange({ ...filters, search: event.target.value })
          }
        />
      </div>
      <div>
        <Label htmlFor="report-type">Analysis type</Label>
        <select
          id="report-type"
          className={selectStyle}
          value={filters.kind}
          onChange={(event) =>
            onChange({ ...filters, kind: event.target.value })
          }
        >
          <option value="">All types</option>
          {Object.entries(kindLabels).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="report-status">Review status</Label>
        <select
          id="report-status"
          className={selectStyle}
          value={filters.status}
          onChange={(event) =>
            onChange({ ...filters, status: event.target.value })
          }
        >
          <option value="">All statuses</option>
          <option value="new">Awaiting review</option>
          <option value="reviewed">Reviewed</option>
        </select>
      </div>
      <div>
        <Label htmlFor="report-from">From date (UTC)</Label>
        <Input
          id="report-from"
          type="date"
          value={filters.since}
          onChange={(event) =>
            onChange({ ...filters, since: event.target.value })
          }
        />
      </div>
      <div>
        <Label htmlFor="report-to">Through date (UTC)</Label>
        <Input
          id="report-to"
          type="date"
          value={filters.until}
          onChange={(event) =>
            onChange({ ...filters, until: event.target.value })
          }
        />
      </div>
      <Button
        variant="ghost"
        className="self-end"
        onClick={() => onChange(emptyFilters)}
      >
        Reset filters
      </Button>
    </div>
  );
}
