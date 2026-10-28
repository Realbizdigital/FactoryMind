import { describe, expect, it } from 'vitest';
import { calculatePlan, defaultPlan, relativeChange } from './capacity-plan';
describe('capacity estimates', () => {
  it('accounts for downtime, performance, quality, machine count, and energy tariff', () => {
    const result = calculatePlan({
      hours: 1,
      machines: 2,
      cycleSeconds: 60,
      availability: 50,
      performance: 100,
      quality: 80,
      activePower: 10,
      idlePower: 2,
      tariff: 0.2,
    });
    expect(result).toMatchObject({
      totalUnits: 60,
      goodUnits: 48,
      energy: 12,
      oee: 40,
    });
    expect(result.dailyCost).toBeCloseTo(2.4);
    expect(result.costPerGoodUnit).toBeCloseTo(0.05);
  });
  it('retains downtime energy at zero availability and avoids division by zero', () => {
    const result = calculatePlan({ ...defaultPlan, availability: 0 });
    expect(result.goodUnits).toBe(0);
    expect(result.costPerGoodUnit).toBeNull();
    expect(result.energy).toBe(24);
  });
  it('does not count rejects as good output', () => {
    expect(calculatePlan({ ...defaultPlan, quality: 0 }).goodUnits).toBe(0);
  });
  it('rounds down output rather than promising partial units', () => {
    expect(
      calculatePlan({
        ...defaultPlan,
        hours: 1,
        cycleSeconds: 59,
        availability: 100,
        performance: 100,
        quality: 100,
      }).goodUnits
    ).toBe(61);
  });
  it.each([
    { hours: 25 },
    { machines: 1.5 },
    { cycleSeconds: 0 },
    { quality: 101 },
    { activePower: -1 },
    { tariff: Infinity },
    { availability: NaN },
  ])('rejects invalid assumptions %j', (override) => {
    expect(() => calculatePlan({ ...defaultPlan, ...override })).toThrow();
  });
  it('reports relative change only when baseline is nonzero', () => {
    expect(relativeChange(100, 120)).toBeCloseTo(20);
    expect(relativeChange(100, 80)).toBeCloseTo(-20);
    expect(relativeChange(0, 12)).toBeNull();
  });
});
