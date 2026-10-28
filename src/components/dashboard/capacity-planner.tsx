'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SaveAnalysis } from './save-analysis';
import {
  calculatePlan,
  defaultPlan,
  planSchema,
  relativeChange,
  type PlanInput,
} from '@/lib/capacity-plan';
const fields: {
  key: keyof PlanInput;
  label: string;
  min: number;
  max: number;
  step: number;
}[] = [
  {
    key: 'hours',
    label: 'Scheduled hours per day',
    min: 0.1,
    max: 24,
    step: 0.1,
  },
  { key: 'machines', label: 'Identical machines', min: 1, max: 1000, step: 1 },
  {
    key: 'cycleSeconds',
    label: 'Ideal cycle time (seconds/unit)',
    min: 0.1,
    max: 86400,
    step: 0.1,
  },
  { key: 'availability', label: 'Availability (%)', min: 0, max: 100, step: 1 },
  { key: 'performance', label: 'Performance (%)', min: 0, max: 100, step: 1 },
  { key: 'quality', label: 'Good quality (%)', min: 0, max: 100, step: 1 },
  {
    key: 'activePower',
    label: 'Active power per machine (kW)',
    min: 0,
    max: 10000,
    step: 0.1,
  },
  {
    key: 'idlePower',
    label: 'Downtime power per machine (kW)',
    min: 0,
    max: 10000,
    step: 0.1,
  },
  {
    key: 'tariff',
    label: 'Energy price per kWh',
    min: 0,
    max: 100,
    step: 0.01,
  },
];
type EditablePlan = Record<keyof PlanInput, string>;
const editable = (plan: PlanInput): EditablePlan =>
  Object.fromEntries(
    Object.entries(plan).map(([key, value]) => [key, String(value)])
  ) as EditablePlan;
function parse(plan: EditablePlan) {
  return planSchema.safeParse(
    Object.fromEntries(
      Object.entries(plan).map(([key, value]) => [
        key,
        value.trim() === '' ? NaN : Number(value),
      ])
    )
  );
}
const number = (value: number) =>
  value.toLocaleString('en-GB', { maximumFractionDigits: 2 });
export function CapacityPlanner() {
  const [baseline, setBaseline] = useState(editable(defaultPlan));
  const [scenario, setScenario] = useState(
    editable({ ...defaultPlan, availability: 90, performance: 95 })
  );
  const [currency, setCurrency] = useState('EUR');
  const baseInput = parse(baseline);
  const scenarioInput = parse(scenario);
  const base = baseInput.success ? calculatePlan(baseInput.data) : null;
  const next = scenarioInput.success ? calculatePlan(scenarioInput.data) : null;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Capacity &amp; Energy Planner</h1>
        <p className="text-muted-foreground">
          Compare a baseline with a what-if scenario using transparent
          calculations. No external service or factory connection required.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Label htmlFor="plan-currency">Cost currency</Label>
        <select
          id="plan-currency"
          className="rounded border bg-background p-2"
          value={currency}
          onChange={(event) => setCurrency(event.target.value)}
        >
          {['EUR', 'USD', 'GBP'].map((code) => (
            <option key={code}>{code}</option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          Uses your entered tariff; no exchange-rate conversion.
        </span>
        <Button variant="outline" onClick={() => setScenario({ ...baseline })}>
          Copy baseline to scenario
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setBaseline(editable(defaultPlan));
            setScenario(
              editable({ ...defaultPlan, availability: 90, performance: 95 })
            );
          }}
        >
          Reset assumptions
        </Button>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        {[
          {
            name: 'Baseline',
            values: baseline,
            update: setBaseline,
            parsed: baseInput,
          },
          {
            name: 'Scenario',
            values: scenario,
            update: setScenario,
            parsed: scenarioInput,
          },
        ].map(({ name, values, update, parsed }) => (
          <Card key={name}>
            <CardHeader>
              <CardTitle>{name} assumptions</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              {fields.map((field) => {
                const id = name.toLowerCase() + '-' + field.key;
                const errors = parsed.success
                  ? undefined
                  : parsed.error.flatten().fieldErrors[field.key];
                return (
                  <div key={field.key}>
                    <Label htmlFor={id}>{field.label}</Label>
                    <Input
                      id={id}
                      type="number"
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      value={values[field.key]}
                      aria-invalid={!!errors}
                      aria-describedby={errors ? id + '-error' : undefined}
                      onChange={(event) =>
                        update({ ...values, [field.key]: event.target.value })
                      }
                    />
                    {errors && (
                      <p
                        id={id + '-error'}
                        className="text-xs text-destructive"
                      >
                        Enter {field.min}-{field.max}
                        {field.key === 'machines' ? ' whole machines' : ''}.
                      </p>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        ))}
      </div>
      {base && next ? (
        <>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-left text-sm">
              <caption className="p-3 text-left font-semibold">
                Daily estimates from your assumptions
              </caption>
              <thead>
                <tr className="border-b">
                  <th scope="col" className="p-3">
                    Metric
                  </th>
                  <th scope="col" className="p-3">
                    Baseline
                  </th>
                  <th scope="col" className="p-3">
                    Scenario
                  </th>
                  <th scope="col" className="p-3">
                    Change
                  </th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ['Good units/day', base.goodUnits, next.goodUnits, ''],
                    ['Total units/day', base.totalUnits, next.totalUnits, ''],
                    ['Energy/day', base.energy, next.energy, ' kWh'],
                    [
                      'Energy cost/day',
                      base.dailyCost,
                      next.dailyCost,
                      ' ' + currency,
                    ],
                    ['OEE', base.oee, next.oee, '%'],
                  ] as [string, number, number, string][]
                ).map(([label, before, after, unit]) => (
                  <tr key={label} className="border-b">
                    <th scope="row" className="p-3 font-medium">
                      {label}
                    </th>
                    <td className="p-3">
                      {number(before)}
                      {unit}
                    </td>
                    <td className="p-3">
                      {number(after)}
                      {unit}
                    </td>
                    <td className="p-3">
                      {relativeChange(before, after) === null
                        ? 'N/A (zero baseline)'
                        : `${number(relativeChange(before, after)!)}%`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p aria-live="polite">
            Scenario energy cost per good unit:{' '}
            {next.costPerGoodUnit === null
              ? 'N/A (no good units)'
              : number(next.costPerGoodUnit) + ' ' + currency}
            . Higher output can increase daily energy use even when unit costs
            fall.
          </p>
          <SaveAnalysis
            draft={{
              kind: 'planning',
              title: 'Capacity and energy scenario',
              summary: `What-if estimate, not measured output. Baseline ${base.goodUnits} good units/day; scenario ${next.goodUnits}. Scenario OEE ${number(next.oee)}%. Daily energy cost ${number(next.dailyCost)} ${currency}. Assumptions: ${JSON.stringify(scenarioInput.success ? scenarioInput.data : {})}.`,
              metrics: {
                goodUnits: next.goodUnits,
                energy: next.energy,
                dailyCost: next.dailyCost,
              },
            }}
          />
        </>
      ) : (
        <p role="alert" className="text-destructive">
          Correct the highlighted assumptions to calculate a comparison.
        </p>
      )}
      <details className="rounded-lg border p-4">
        <summary className="cursor-pointer font-medium">
          Calculation method and limits
        </summary>
        <div className="mt-3 space-y-2 text-sm text-muted-foreground">
          <p>
            OEE = availability * performance * quality, using fractions. Total
            units = floor(hours * 3600 * machines * availability * performance /
            ideal cycle time). Good units = floor(total units * quality).
          </p>
          <p>
            Daily energy = hours * machines * (availability * active power +
            downtime fraction * downtime power). Cost = energy * tariff. Active
            power is assumed throughout available time, including speed losses
            and rejected units. No demand charges, standby outside scheduled
            hours, startup costs, material costs, or maintenance costs are
            included.
          </p>
          <p>
            Machines are assumed identical and independent, without bottlenecks
            or shared resources. These calculations support planning; they are
            not a production forecast, safety assessment, or measured energy
            report.
          </p>
        </div>
      </details>
    </div>
  );
}
