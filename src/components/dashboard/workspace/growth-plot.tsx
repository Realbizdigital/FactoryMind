import type { GrowthReport } from '@/server/operations';

const WIDTH = 320;
const HEIGHT = 200;
const LEFT = 46;
const RIGHT = 10;
const TOP = 10;
const BOTTOM = 34;
const ANCHORS = ['start', 'middle', 'end'] as const;
const short = (value: number) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: 2 });

function padded(values: number[]) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const margin = (high - low) * 0.06;
  return [low - margin, high + margin] as const;
}

/**
 * Cumulative failures against cumulative operating hours, both on log scales, where the
 * Crow-AMSAA model N(t) = λt^β is a straight line of slope β. The whole-history fit is
 * solid; the two segments of a change point are dashed and meet at the change.
 */
export function GrowthPlot({
  points,
  curves,
  beta,
}: {
  points: GrowthReport['plot']['points'];
  curves: GrowthReport['plot']['curves'];
  beta: number;
}) {
  const log = Math.log10;
  const all = [...points, ...curves.flat()];
  const [x0, x1] = padded(all.map((point) => log(point.hours)));
  const [y0, y1] = padded(all.map((point) => log(point.failures)));
  // Positions from logarithms of hours (x) and failures (y).
  const sx = (x: number) =>
    LEFT + ((x - x0) / (x1 - x0)) * (WIDTH - LEFT - RIGHT);
  const sy = (y: number) =>
    TOP + ((y1 - y) / (y1 - y0)) * (HEIGHT - TOP - BOTTOM);
  const ticks = (low: number, high: number) => [low, (low + high) / 2, high];
  const path = (curve: GrowthReport['plot']['points']) =>
    curve
      .map((point) => `${sx(log(point.hours))},${sy(log(point.failures))}`)
      .join(' ');
  const label = `Cumulative failures against operating hours on log-log axes: ${points.length} failures with the fitted line for β ${short(beta)}${curves.length > 1 ? ' and the two segments either side of the change point' : ''}.`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="h-auto w-full max-w-md text-foreground"
    >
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
      </g>
      <g fill="currentColor" fontSize={9}>
        {ticks(y0, y1).map((y, index) => (
          <text key={index} x={LEFT - 4} y={sy(y) + 3} textAnchor="end">
            {short(10 ** y)}
          </text>
        ))}
        {ticks(x0, x1).map((x, index) => (
          <text
            key={index}
            x={sx(x)}
            y={HEIGHT - BOTTOM + 12}
            textAnchor={ANCHORS[index]}
          >
            {short(10 ** x)}
          </text>
        ))}
        <text
          transform={`translate(10 ${(TOP + HEIGHT - BOTTOM) / 2}) rotate(-90)`}
          textAnchor="middle"
        >
          Failures (log)
        </text>
        <text x={(LEFT + WIDTH - RIGHT) / 2} y={HEIGHT - 4} textAnchor="middle">
          Operating hours (log scale)
        </text>
      </g>
      {curves.map((curve, index) => (
        <polyline
          key={index}
          className={index ? 'text-muted-foreground' : 'text-primary'}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeDasharray={index ? '4 3' : undefined}
          points={path(curve)}
        />
      ))}
      <g fill="currentColor">
        {points.map((point, index) => (
          <circle
            key={index}
            cx={sx(log(point.hours))}
            cy={sy(log(point.failures))}
            r={2.5}
          />
        ))}
      </g>
    </svg>
  );
}
