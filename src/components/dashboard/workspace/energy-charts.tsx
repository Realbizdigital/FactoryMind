import type { ReactNode } from 'react';
import type { EnergyDay } from '@/server/operations';

const WIDTH = 360;
const HEIGHT = 200;
const LEFT = 52;
const RIGHT = 10;
const TOP = 14;
const BOTTOM = 34;
/** Width of the label at the start of the reporting period, in chart units. */
const REPORTING_LABEL = 48;
/** Energy per unit soars on days of little output; the scale stops at this many medians. */
const SCALE_MEDIANS = 3;
const short = (value: number) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: 3 });
const day = (date: string) =>
  new Date(date + 'T00:00:00.000Z').toLocaleDateString(undefined, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  });

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Axes, the zero line when 0 is inside, and the start of the reporting period. */
function Frame({
  days,
  low,
  high,
  yLabel,
  children,
}: {
  days: EnergyDay[];
  low: number;
  high: number;
  yLabel: string;
  children: (
    sx: (index: number) => number,
    sy: (y: number) => number
  ) => ReactNode;
}) {
  const sx = (index: number) =>
    LEFT + (index / Math.max(1, days.length - 1)) * (WIDTH - LEFT - RIGHT);
  const sy = (y: number) =>
    TOP + ((high - y) / (high - low)) * (HEIGHT - TOP - BOTTOM);
  const reporting = days.findIndex((value) => value.period === 'reporting');
  const divider = reporting > 0 ? sx(reporting - 0.5) : null;
  // A short reporting period starts near the right edge: label it on the left of the rule.
  const leftward =
    divider !== null && divider > WIDTH - RIGHT - REPORTING_LABEL;
  return (
    <>
      <g
        className="text-muted-foreground"
        stroke="currentColor"
        strokeWidth={0.5}
      >
        <line x1={LEFT} x2={LEFT} y1={TOP} y2={HEIGHT - BOTTOM} />
        <line
          x1={LEFT}
          x2={WIDTH - RIGHT}
          y1={HEIGHT - BOTTOM}
          y2={HEIGHT - BOTTOM}
        />
        {low < 0 && high > 0 && (
          <line x1={LEFT} x2={WIDTH - RIGHT} y1={sy(0)} y2={sy(0)} />
        )}
        {divider !== null && (
          <line
            x1={divider}
            x2={divider}
            y1={TOP}
            y2={HEIGHT - BOTTOM}
            strokeDasharray="3 3"
          />
        )}
      </g>
      <g fill="currentColor" fontSize={9}>
        {[low, (low + high) / 2, high].map((value, index) => (
          <text key={index} x={LEFT - 4} y={sy(value) + 3} textAnchor="end">
            {short(value)}
          </text>
        ))}
        <text x={LEFT} y={HEIGHT - BOTTOM + 12}>
          {day(days[0].date)}
        </text>
        <text x={WIDTH - RIGHT} y={HEIGHT - BOTTOM + 12} textAnchor="end">
          {day(days[days.length - 1].date)}
        </text>
        {divider !== null && (
          <text
            x={leftward ? divider - 3 : divider + 3}
            y={TOP - 4}
            textAnchor={leftward ? 'end' : 'start'}
          >
            Reporting
          </text>
        )}
        <text
          transform={`translate(10 ${(TOP + HEIGHT - BOTTOM) / 2}) rotate(-90)`}
          textAnchor="middle"
        >
          {yLabel}
        </text>
        <text x={(LEFT + WIDTH - RIGHT) / 2} y={HEIGHT - 4} textAnchor="middle">
          UTC day
        </text>
      </g>
      {children(sx, sy)}
    </>
  );
}

/**
 * Energy per good unit by day as dots against what the baseline model expects for the
 * day's output as dashes. Days outside their prediction interval are larger, in the
 * destructive colour above it and the accent colour below. Days of very little output
 * would set the scale, so it stops at three times the median; higher days sit on the top
 * edge as open dots, and their expected values are left off.
 */
export function EnpiChart({ days }: { days: EnergyDay[] }) {
  const actual = days.flatMap((value, index) =>
    value.energyPerUnit === null
      ? []
      : [{ index, value: value.energyPerUnit, flag: value.flag }]
  );
  const expected = days.flatMap((value, index) =>
    value.expected === null || !(value.goodUnits > 0)
      ? []
      : [{ index, value: value.expected / value.goodUnits }]
  );
  if (!actual.length) return null;
  const values = [...actual, ...expected].map((point) => point.value);
  const typical = median(actual.map((point) => Math.abs(point.value)));
  const ceiling = typical > 0 ? SCALE_MEDIANS * typical : Infinity;
  const low = Math.min(0, ...values);
  const high = Math.min(Math.max(...values), ceiling);
  const top = high > low ? high : low + 1;
  const clipped = actual.filter((point) => point.value > top).length;
  const label = `Energy per good unit on ${actual.length} measured days with output${expected.length ? ', with what the baseline model expects for each' : ''}${clipped ? `; days of little output above the scale sit on its top edge: ${clipped}` : ''}.`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="h-auto w-full max-w-lg text-foreground"
    >
      <Frame days={days} low={low} high={top} yLabel="Energy per good unit">
        {(sx, sy) => (
          <>
            <g className="text-primary" stroke="currentColor" strokeWidth={1.5}>
              {expected
                .filter((point) => point.value <= top)
                .map((point) => (
                  <line
                    key={point.index}
                    x1={sx(point.index) - 3}
                    x2={sx(point.index) + 3}
                    y1={sy(point.value)}
                    y2={sy(point.value)}
                  />
                ))}
            </g>
            <g fill="currentColor" stroke="currentColor">
              {actual.map((point) => (
                <circle
                  key={point.index}
                  cx={sx(point.index)}
                  cy={sy(Math.min(point.value, top))}
                  r={point.flag ? 3.2 : 2}
                  fillOpacity={point.value > top ? 0 : 1}
                  strokeWidth={0.8}
                  className={
                    point.flag === 'above'
                      ? 'text-destructive'
                      : point.flag === 'below'
                        ? 'text-chart-2'
                        : undefined
                  }
                />
              ))}
            </g>
          </>
        )}
      </Frame>
    </svg>
  );
}

/**
 * The CUSUM of actual less expected energy over measured days. It wanders about 0 through
 * the baseline and ends it at 0; afterwards a steady fall is a steady saving and a rise
 * is energy used beyond what the output needed.
 */
export function CusumChart({ days }: { days: EnergyDay[] }) {
  const points = days.flatMap((value, index) =>
    value.cusum === null ? [] : [{ index, value: value.cusum }]
  );
  if (points.length < 2) return null;
  const values = points.map((point) => point.value);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const span = high - low || 1;
  const last = points[points.length - 1].value;
  const label = `CUSUM of actual less expected energy over ${points.length} measured days, ending at ${short(last)}; below 0 means energy saved against the baseline.`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="h-auto w-full max-w-lg text-foreground"
    >
      <Frame
        days={days}
        low={low - span * 0.05}
        high={high + span * 0.05}
        yLabel="CUSUM"
      >
        {(sx, sy) => (
          <polyline
            className="text-primary"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            points={points
              .map((point) => `${sx(point.index)},${sy(point.value)}`)
              .join(' ')}
          />
        )}
      </Frame>
    </svg>
  );
}
