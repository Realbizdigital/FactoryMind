import { z } from 'zod';
export const planSchema = z.object({
  hours: z.number().finite().min(0.1).max(24),
  machines: z.number().int().min(1).max(1000),
  cycleSeconds: z.number().finite().min(0.1).max(86400),
  availability: z.number().finite().min(0).max(100),
  performance: z.number().finite().min(0).max(100),
  quality: z.number().finite().min(0).max(100),
  activePower: z.number().finite().min(0).max(10000),
  idlePower: z.number().finite().min(0).max(10000),
  tariff: z.number().finite().min(0).max(100),
});
export type PlanInput = z.infer<typeof planSchema>;
export const defaultPlan: PlanInput = {
  hours: 8,
  machines: 1,
  cycleSeconds: 30,
  availability: 85,
  performance: 90,
  quality: 98,
  activePower: 12,
  idlePower: 3,
  tariff: 0.15,
};
export function calculatePlan(input: PlanInput) {
  const data = planSchema.parse(input);
  const availability = data.availability / 100;
  const totalUnits = Math.floor(
    (data.hours * 3600 * data.machines * availability * data.performance) /
      100 /
      data.cycleSeconds
  );
  const goodUnits = Math.floor((totalUnits * data.quality) / 100);
  const energy =
    data.hours *
    data.machines *
    (availability * data.activePower + (1 - availability) * data.idlePower);
  const dailyCost = energy * data.tariff;
  return {
    totalUnits,
    goodUnits,
    energy,
    dailyCost,
    costPerGoodUnit: goodUnits ? dailyCost / goodUnits : null,
    oee: (data.availability * data.performance * data.quality) / 10000,
  };
}
export function relativeChange(
  baseline: number,
  scenario: number
): number | null {
  return baseline === 0 ? null : ((scenario - baseline) / baseline) * 100;
}
