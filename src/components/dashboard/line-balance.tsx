'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SaveAnalysis } from './save-analysis';
import {
  analyzeLine,
  defaultLine,
  lineSchema,
  type LineInput,
} from '@/lib/line-balance';

const stationFields = [
  { key: 'name', label: 'Station name', type: 'text' },
  { key: 'cycleSeconds', label: 'Cycle time (s/unit)', type: 'number' },
  { key: 'machines', label: 'Parallel machines', type: 'number' },
  { key: 'availability', label: 'Availability (%)', type: 'number' },
  { key: 'yield', label: 'First-pass yield (%)', type: 'number' },
] as const;
type StationKey = (typeof stationFields)[number]['key'];
type EditableStation = Record<StationKey, string>;
type EditableLine = {
  hours: string;
  demand: string;
  stations: EditableStation[];
};
const editable = (line: LineInput): EditableLine => ({
  hours: String(line.hours),
  demand: line.demand === undefined ? '' : String(line.demand),
  stations: line.stations.map((station) => ({
    name: station.name,
    cycleSeconds: String(station.cycleSeconds),
    machines: String(station.machines),
    availability: String(station.availability),
    yield: String(station.yield ?? 100),
  })),
});
const numeric = (value: string) => (value.trim() === '' ? NaN : Number(value));
function parse(line: EditableLine) {
  return lineSchema.safeParse({
    hours: numeric(line.hours),
    ...(line.demand.trim() ? { demand: numeric(line.demand) } : {}),
    stations: line.stations.map((station) => ({
      name: station.name,
      cycleSeconds: numeric(station.cycleSeconds),
      machines: numeric(station.machines),
      availability: numeric(station.availability),
      yield: numeric(station.yield),
    })),
  });
}
const number = (value: number) =>
  value.toLocaleString('en-GB', { maximumFractionDigits: 1 });

export function LineBalance() {
  const [line, setLine] = useState(editable(defaultLine));
  const parsed = parse(line);
  const result = parsed.success ? analyzeLine(parsed.data) : null;
  const invalid = new Set(
    parsed.success
      ? []
      : parsed.error.issues.map((issue) => issue.path.join('.'))
  );
  const setStation = (index: number, key: StationKey, value: string) =>
    setLine({
      ...line,
      stations: line.stations.map((station, position) =>
        position === index ? { ...station, [key]: value } : station
      ),
    });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Production line bottleneck analysis</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Model a serial line, station by station. The slowest station after
          availability and downstream scrap limits good output. Calculated in
          your browser from your assumptions; buffers, changeovers and
          variability are not modeled.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="line-hours">Line hours per day</Label>
            <Input
              id="line-hours"
              type="number"
              min={0.1}
              max={24}
              step={0.1}
              value={line.hours}
              aria-invalid={invalid.has('hours')}
              onChange={(event) =>
                setLine({ ...line, hours: event.target.value })
              }
            />
          </div>
          <div>
            <Label htmlFor="line-demand">Daily demand (good units)</Label>
            <Input
              id="line-demand"
              type="number"
              min={1}
              step={1}
              placeholder="Optional"
              value={line.demand}
              aria-invalid={invalid.has('demand')}
              onChange={(event) =>
                setLine({ ...line, demand: event.target.value })
              }
            />
          </div>
        </div>
        <ol className="space-y-3">
          {line.stations.map((station, index) => (
            <li key={index} className="rounded border p-3">
              <fieldset className="grid gap-3 sm:grid-cols-6">
                <legend className="sr-only">Station {index + 1}</legend>
                {stationFields.map((field) => {
                  const id = `station-${index}-${field.key}`;
                  return (
                    <div key={field.key}>
                      <Label htmlFor={id}>
                        {field.label}
                        <span className="sr-only">
                          {' '}
                          for station {index + 1}
                        </span>
                      </Label>
                      <Input
                        id={id}
                        type={field.type}
                        value={station[field.key]}
                        aria-invalid={invalid.has(
                          `stations.${index}.${field.key}`
                        )}
                        onChange={(event) =>
                          setStation(index, field.key, event.target.value)
                        }
                      />
                    </div>
                  );
                })}
                <Button
                  type="button"
                  variant="outline"
                  className="self-end"
                  disabled={line.stations.length === 1}
                  onClick={() =>
                    setLine({
                      ...line,
                      stations: line.stations.filter(
                        (_, position) => position !== index
                      ),
                    })
                  }
                >
                  Remove station {index + 1}
                </Button>
              </fieldset>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={line.stations.length >= 30}
            onClick={() =>
              setLine({
                ...line,
                stations: [
                  ...line.stations,
                  {
                    name: `Station ${line.stations.length + 1}`,
                    cycleSeconds: '30',
                    machines: '1',
                    availability: '90',
                    yield: '100',
                  },
                ],
              })
            }
          >
            Add station
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => setLine(editable(defaultLine))}
          >
            Reset sample line
          </Button>
        </div>
        {result ? (
          <div className="space-y-4">
            <p role="status" className="font-medium">
              Bottleneck: {result.bottleneck.name}. The line can deliver about{' '}
              {number(result.throughputPerHour)} good units per hour,{' '}
              {result.dailyGoodUnits.toLocaleString('en-GB')} per day, with{' '}
              {number(result.lineYieldPercent)}% cumulative yield.
              {result.nextConstraint
                ? ` Relieving it raises the ceiling to ${number(result.nextConstraint.throughputPerHour)}/hour at ${result.nextConstraint.name}.`
                : ''}
            </p>
            {result.demand && (
              <p>
                Takt time {number(result.demand.taktSeconds)} s for{' '}
                {result.demand.dailyDemand.toLocaleString('en-GB')} units/day.{' '}
                {result.demand.meetsDemand
                  ? `Capacity exceeds demand by ${result.demand.gapUnits.toLocaleString('en-GB')} units/day.`
                  : `Short by ${(-result.demand.gapUnits).toLocaleString('en-GB')} units/day; below demand: ${result.demand.shortStations.join(', ')}.`}
                {result.demand.bottleneckMachinesNeeded !== null &&
                  ` Demand needs ${result.demand.bottleneckMachinesNeeded} machine${result.demand.bottleneckMachinesNeeded === 1 ? '' : 's'} at ${result.bottleneck.name} at current performance.`}
              </p>
            )}
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <caption className="p-3 text-left font-semibold">
                  Station load at line throughput
                </caption>
                <thead>
                  <tr className="border-b">
                    <th scope="col" className="p-3">
                      Station
                    </th>
                    <th scope="col" className="p-3">
                      Capacity/hour
                    </th>
                    <th scope="col" className="p-3">
                      Good-output ceiling/hour
                    </th>
                    <th scope="col" className="p-3">
                      Utilization
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {result.stations.map((station) => (
                    <tr key={station.name} className="border-b">
                      <th scope="row" className="p-3 font-medium">
                        {station.name}
                        {station.isBottleneck ? ' (bottleneck)' : ''}
                      </th>
                      <td className="p-3">{number(station.capacityPerHour)}</td>
                      <td className="p-3">
                        {number(station.goodOutputCeilingPerHour)}
                      </td>
                      <td className="p-3">
                        {station.utilizationPercent === null
                          ? 'N/A (stopped)'
                          : `${number(station.utilizationPercent)}%`}
                        <div
                          aria-hidden="true"
                          className="mt-1 h-1.5 rounded bg-muted"
                        >
                          <div
                            className="h-1.5 rounded bg-primary"
                            style={{
                              width: `${Math.min(100, station.utilizationPercent ?? 0)}%`,
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm text-muted-foreground">
              Line balance efficiency:{' '}
              {result.balanceEfficiencyPercent === null
                ? 'N/A (a station produces no good output)'
                : `${number(result.balanceEfficiencyPercent)}%`}
              . Higher values mean work is spread evenly across stations.
            </p>
            <SaveAnalysis
              draft={{
                kind: 'planning',
                title: 'Line bottleneck analysis',
                summary:
                  `Serial line estimate, not measured output. Bottleneck ${result.bottleneck.name}; ${number(result.throughputPerHour)} good units/hour, ${result.dailyGoodUnits} per day.${result.demand ? ` Demand ${result.demand.dailyDemand}/day, gap ${result.demand.gapUnits}.` : ''} Stations: ${result.stations.map((station) => `${station.name} ${station.utilizationPercent === null ? 'stopped' : number(station.utilizationPercent) + '%'}`).join('; ')}.`.slice(
                    0,
                    2000
                  ),
                metrics: {
                  throughput: result.throughputPerHour,
                  goodUnits: result.dailyGoodUnits,
                },
              }}
            />
          </div>
        ) : (
          <p role="alert" className="text-destructive">
            Correct the highlighted line assumptions: hours 0.1-24, whole
            machines 1-1000, cycle time 0.1-86400 s, percentages 0-100 and named
            stations.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
