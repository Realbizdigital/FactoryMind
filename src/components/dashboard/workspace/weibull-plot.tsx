import type { WeibullReport } from '@/server/operations';

const WIDTH = 320;
const HEIGHT = 200;
const LEFT = 52;
const RIGHT = 10;
const TOP = 10;
const BOTTOM = 34;
const UNRELIABILITY_TICKS = [0.01, 0.1, 0.632, 0.9, 0.99];
const ANCHORS = ['start', 'middle', 'end'] as const;
/** ln(-ln(1 - F)): the Weibull probability scale, on which the model is a straight line. */
const probit = (unreliability: number) =>
  Math.log(-Math.log(1 - unreliability));
const short = (value: number) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: 2 });

function padded(values: number[]) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const margin = (high - low) * 0.06;
  return [low - margin, high + margin] as const;
}

/**
 * Failures at their median ranks against hours in service, both on Weibull scales, with
 * the headline fit as a line. Points that bend away from the line suggest mixed modes.
 */
export function WeibullPlot({
  points,
  headline,
}: {
  points: WeibullReport['plot']['points'];
  headline: NonNullable<WeibullReport['headline']>;
}) {
  const xs = points.map((point) => Math.log(point.hours));
  const ys = points.map((point) => probit(point.unreliability));
  const line = (x: number) => headline.beta * (x - Math.log(headline.eta));
  const [x0, x1] = padded(xs);
  const [y0, y1] = padded([...ys, line(x0), line(x1)]);
  const sx = (x: number) =>
    LEFT + ((x - x0) / (x1 - x0)) * (WIDTH - LEFT - RIGHT);
  const sy = (y: number) =>
    TOP + ((y1 - y) / (y1 - y0)) * (HEIGHT - TOP - BOTTOM);
  const hourTicks = [x0, (x0 + x1) / 2, x1];
  const rankTicks = UNRELIABILITY_TICKS.filter((value) => {
    const y = probit(value);
    return y >= y0 && y <= y1;
  });
  const label = `Weibull probability plot: ${points.length} failure${points.length === 1 ? '' : 's'} by hours in service and median rank, with the fitted line for β ${short(headline.beta)} and η ${short(headline.eta)} hours.`;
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
        {rankTicks.map((value) => (
          <line
            key={value}
            x1={LEFT}
            x2={WIDTH - RIGHT}
            y1={sy(probit(value))}
            y2={sy(probit(value))}
            strokeDasharray="2 2"
          />
        ))}
        <line x1={LEFT} x2={LEFT} y1={TOP} y2={HEIGHT - BOTTOM} />
        <line
          x1={LEFT}
          x2={WIDTH - RIGHT}
          y1={HEIGHT - BOTTOM}
          y2={HEIGHT - BOTTOM}
        />
      </g>
      <g fill="currentColor" fontSize={9}>
        {rankTicks.map((value) => (
          <text
            key={value}
            x={LEFT - 4}
            y={sy(probit(value)) + 3}
            textAnchor="end"
          >
            {`${Number((value * 100).toFixed(1))}%`}
          </text>
        ))}
        {hourTicks.map((x, index) => (
          <text
            key={index}
            x={sx(x)}
            y={HEIGHT - BOTTOM + 12}
            textAnchor={ANCHORS[index]}
          >
            {short(Math.exp(x))}
          </text>
        ))}
        <text
          transform={`translate(10 ${(TOP + HEIGHT - BOTTOM) / 2}) rotate(-90)`}
          textAnchor="middle"
        >
          Failed (median rank)
        </text>
        <text x={(LEFT + WIDTH - RIGHT) / 2} y={HEIGHT - 4} textAnchor="middle">
          Hours in service (log scale)
        </text>
      </g>
      <line
        className="text-primary"
        stroke="currentColor"
        strokeWidth={1.5}
        x1={sx(x0)}
        y1={sy(line(x0))}
        x2={sx(x1)}
        y2={sy(line(x1))}
      />
      <g fill="currentColor">
        {xs.map((x, index) => (
          <circle key={index} cx={sx(x)} cy={sy(ys[index])} r={2.5} />
        ))}
      </g>
    </svg>
  );
}
