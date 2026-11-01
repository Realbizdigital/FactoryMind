import { describe, expect, it } from 'vitest';
import { analyzeLine, defaultLine, type LineInput } from './line-balance';

const line: LineInput = {
  hours: 8,
  stations: [
    { name: 'Cut', cycleSeconds: 10, machines: 1, availability: 100 },
    {
      name: 'Weld',
      cycleSeconds: 30,
      machines: 2,
      availability: 90,
      yield: 90,
    },
    {
      name: 'Pack',
      cycleSeconds: 12,
      machines: 1,
      availability: 100,
      yield: 100,
    },
  ],
};

describe('serial line analysis', () => {
  it('finds the bottleneck after availability, parallel machines and scrap', () => {
    const result = analyzeLine(line);
    expect(result.bottleneck).toEqual({ index: 1, name: 'Weld' });
    expect(result.throughputPerHour).toBeCloseTo(194.4, 9);
    expect(result.dailyGoodUnits).toBe(1555);
    expect(result.lineYieldPercent).toBeCloseTo(90, 9);
    expect(result.nextConstraint).toEqual({
      index: 2,
      name: 'Pack',
      throughputPerHour: 300,
    });
    expect(result.balanceEfficiencyPercent).toBeCloseTo(74.93, 2);
    expect(result.demand).toBeNull();
    const [cut, weld, pack] = result.stations;
    expect(cut.capacityPerHour).toBeCloseTo(360, 9);
    expect(cut.goodOutputCeilingPerHour).toBeCloseTo(324, 9);
    expect(cut.requiredInputPerHour).toBeCloseTo(216, 9);
    expect(cut.utilizationPercent).toBeCloseTo(60, 9);
    expect(weld).toMatchObject({ isBottleneck: true });
    expect(weld.utilizationPercent).toBeCloseTo(100, 9);
    expect(pack.utilizationPercent).toBeCloseTo(64.8, 9);
    expect(cut.isBottleneck).toBe(false);
  });

  it('compares the line with daily demand and sizes the bottleneck', () => {
    const short = analyzeLine({ ...line, demand: 2000 }).demand!;
    expect(short).toMatchObject({
      dailyDemand: 2000,
      gapUnits: -445,
      meetsDemand: false,
      shortStations: ['Weld'],
      bottleneckMachinesNeeded: 3,
    });
    expect(short.taktSeconds).toBeCloseTo(14.4, 9);
    const met = analyzeLine({ ...line, demand: 1555 }).demand!;
    expect(met).toMatchObject({
      gapUnits: 0,
      meetsDemand: true,
      shortStations: [],
      bottleneckMachinesNeeded: 2,
    });
  });

  it('handles stopped stations and total scrap without dividing by zero', () => {
    const stopped = analyzeLine({
      hours: 8,
      demand: 10,
      stations: [
        { name: 'A', cycleSeconds: 10, machines: 1, availability: 100 },
        { name: 'Down', cycleSeconds: 10, machines: 1, availability: 0 },
      ],
    });
    expect(stopped.throughputPerHour).toBe(0);
    expect(stopped.bottleneck.name).toBe('Down');
    expect(stopped.stations[1].utilizationPercent).toBeNull();
    expect(stopped.stations[0].utilizationPercent).toBe(0);
    expect(stopped.balanceEfficiencyPercent).toBeNull();
    expect(stopped.demand!.bottleneckMachinesNeeded).toBeNull();
    const scrapped = analyzeLine({
      hours: 8,
      stations: [
        { name: 'A', cycleSeconds: 10, machines: 1, availability: 100 },
        {
          name: 'B',
          cycleSeconds: 5,
          machines: 1,
          availability: 100,
          yield: 0,
        },
      ],
    });
    expect(scrapped.throughputPerHour).toBe(0);
    expect(scrapped.bottleneck).toEqual({ index: 1, name: 'B' });
    expect(scrapped.stations[0].requiredInputPerHour).toBe(0);
    expect(scrapped.lineYieldPercent).toBe(0);
  });

  it('keeps the first of equally limiting stations', () => {
    const twins = analyzeLine({
      hours: 1,
      stations: [
        { name: 'First', cycleSeconds: 30, machines: 1, availability: 100 },
        { name: 'Second', cycleSeconds: 30, machines: 1, availability: 100 },
      ],
    });
    expect(twins.bottleneck.name).toBe('First');
    expect(twins.nextConstraint?.name).toBe('Second');
  });

  it('reports no next constraint for a single station and accepts the sample line', () => {
    const single = analyzeLine({
      hours: 1,
      stations: [
        { name: 'Only', cycleSeconds: 60, machines: 1, availability: 100 },
      ],
    });
    expect(single).toMatchObject({
      throughputPerHour: 60,
      dailyGoodUnits: 60,
      nextConstraint: null,
      balanceEfficiencyPercent: 100,
    });
    expect(analyzeLine(defaultLine)).toMatchObject({
      bottleneck: { name: 'Painting' },
      demand: { meetsDemand: false, shortStations: ['Welding', 'Painting'] },
    });
  });

  it('rejects invalid lines', () => {
    for (const input of [
      { ...line, stations: [] },
      { ...line, hours: 0 },
      { ...line, demand: 0 },
      { ...line, stations: [{ ...line.stations[0], machines: 1.5 }] },
      { ...line, stations: [{ ...line.stations[0], yield: 101 }] },
      { ...line, extra: true },
    ])
      expect(() => analyzeLine(input as LineInput)).toThrow();
  });
});
