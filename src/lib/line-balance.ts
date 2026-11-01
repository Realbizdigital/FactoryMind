import { z } from 'zod';

/**
 * Steady-state model of a serial production line. Each station processes every unit in
 * order; parallel machines share a station's work; scrap leaves the line after the
 * station that produced it. Buffers, changeovers, blocking and variability are not
 * modeled, so results are an upper bound for planning, not a simulation.
 */
export const stationSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    cycleSeconds: z.number().finite().min(0.1).max(86400),
    machines: z.number().int().min(1).max(1000),
    availability: z.number().finite().min(0).max(100),
    yield: z.number().finite().min(0).max(100).default(100),
  })
  .strict();
export const lineSchema = z
  .object({
    hours: z.number().finite().min(0.1).max(24),
    stations: z.array(stationSchema).min(1).max(30),
    demand: z.number().int().min(1).max(1e9).optional(),
  })
  .strict();
export type LineInput = z.input<typeof lineSchema>;
export type StationResult = {
  name: string;
  capacityPerHour: number;
  goodOutputCeilingPerHour: number;
  requiredInputPerHour: number;
  utilizationPercent: number | null;
  isBottleneck: boolean;
};
export type LineResult = {
  throughputPerHour: number;
  dailyGoodUnits: number;
  lineYieldPercent: number;
  bottleneck: { index: number; name: string };
  nextConstraint: {
    index: number;
    name: string;
    throughputPerHour: number;
  } | null;
  balanceEfficiencyPercent: number | null;
  stations: StationResult[];
  demand: {
    dailyDemand: number;
    taktSeconds: number;
    gapUnits: number;
    meetsDemand: boolean;
    shortStations: string[];
    bottleneckMachinesNeeded: number | null;
  } | null;
};

export const defaultLine: LineInput = {
  hours: 16,
  demand: 1800,
  stations: [
    {
      name: 'Cutting',
      cycleSeconds: 24,
      machines: 1,
      availability: 92,
      yield: 99,
    },
    {
      name: 'Welding',
      cycleSeconds: 55,
      machines: 2,
      availability: 85,
      yield: 98,
    },
    {
      name: 'Painting',
      cycleSeconds: 30,
      machines: 1,
      availability: 90,
      yield: 97,
    },
    {
      name: 'Assembly',
      cycleSeconds: 40,
      machines: 2,
      availability: 95,
      yield: 99.5,
    },
  ],
};

export function analyzeLine(input: LineInput): LineResult {
  const line = lineSchema.parse(input);
  const count = line.stations.length;
  // Fraction of a station's output that survives every later station, itself included.
  const downstreamYield = new Array<number>(count);
  let survival = 1;
  for (let index = count - 1; index >= 0; index -= 1) {
    survival *= line.stations[index].yield / 100;
    downstreamYield[index] = survival;
  }
  const capacities = line.stations.map(
    (station) =>
      ((station.machines * 3600) / station.cycleSeconds) *
      (station.availability / 100)
  );
  const ceilings = capacities.map(
    (capacity, index) => capacity * downstreamYield[index]
  );
  // Ties go to the station with the lowest own good output, so a zero-yield station is
  // named as the bottleneck rather than the upstream stations it starves of good output.
  const ownOutput = capacities.map(
    (capacity, index) => capacity * (line.stations[index].yield / 100)
  );
  const bottleneckIndex = ceilings.reduce(
    (best, value, index) =>
      value < ceilings[best] ||
      (value === ceilings[best] && ownOutput[index] < ownOutput[best])
        ? index
        : best,
    0
  );
  const throughputPerHour = ceilings[bottleneckIndex];
  const stations = line.stations.map((station, index): StationResult => {
    const requiredInputPerHour =
      downstreamYield[index] === 0
        ? 0
        : throughputPerHour / downstreamYield[index];
    return {
      name: station.name,
      capacityPerHour: capacities[index],
      goodOutputCeilingPerHour: ceilings[index],
      requiredInputPerHour,
      utilizationPercent:
        capacities[index] === 0
          ? null
          : (requiredInputPerHour / capacities[index]) * 100,
      isBottleneck: index === bottleneckIndex,
    };
  });
  let nextConstraint: LineResult['nextConstraint'] = null;
  for (let index = 0; index < count; index += 1)
    if (
      index !== bottleneckIndex &&
      (nextConstraint === null ||
        ceilings[index] < nextConstraint.throughputPerHour)
    )
      nextConstraint = {
        index,
        name: line.stations[index].name,
        throughputPerHour: ceilings[index],
      };
  const secondsPerGoodUnit = ceilings.map((value) =>
    value === 0 ? Infinity : 3600 / value
  );
  const slowest = Math.max(...secondsPerGoodUnit);
  const balanceEfficiencyPercent = Number.isFinite(slowest)
    ? (secondsPerGoodUnit.reduce((sum, value) => sum + value, 0) /
        (count * slowest)) *
      100
    : null;
  const dailyGoodUnits = Math.floor(throughputPerHour * line.hours);
  let demand: LineResult['demand'] = null;
  if (line.demand !== undefined) {
    const requiredRate = line.demand / line.hours;
    const bottleneck = line.stations[bottleneckIndex];
    const perMachine =
      (3600 / bottleneck.cycleSeconds) *
      (bottleneck.availability / 100) *
      downstreamYield[bottleneckIndex];
    demand = {
      dailyDemand: line.demand,
      taktSeconds: (line.hours * 3600) / line.demand,
      gapUnits: dailyGoodUnits - line.demand,
      meetsDemand: dailyGoodUnits >= line.demand,
      shortStations: line.stations
        .filter((_, index) => ceilings[index] < requiredRate)
        .map((station) => station.name),
      bottleneckMachinesNeeded:
        perMachine === 0 ? null : Math.ceil(requiredRate / perMachine - 1e-9),
    };
  }
  return {
    throughputPerHour,
    dailyGoodUnits,
    lineYieldPercent: downstreamYield[0] * 100,
    bottleneck: {
      index: bottleneckIndex,
      name: line.stations[bottleneckIndex].name,
    },
    nextConstraint,
    balanceEfficiencyPercent,
    stations,
    demand,
  };
}
