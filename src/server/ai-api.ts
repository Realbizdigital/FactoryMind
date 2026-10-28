import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { readingsSchema } from './contracts';
import { reserveAnalysis } from './rate-limit';
import { ApiError } from './errors';
const faultSchema = z
  .object({
    equipmentType: z.string().trim().min(1).max(100),
    sensorData: readingsSchema,
    historicalMaintenanceData: z.string().max(5000).optional(),
  })
  .strict();
const optimizationSchema = z
  .object({
    realTimeData: z.string().min(2).max(10000),
    aiModels: z.string().min(1).max(1000),
    optimizationGoals: z
      .array(
        z.enum([
          'Maximize Throughput',
          'Minimize Energy Consumption',
          'Improve Operator Ergonomics',
        ])
      )
      .min(1)
      .max(3),
    constraints: z.string().trim().min(3).max(5000),
  })
  .strict();
const liveSchema = z
  .object({
    workstationId: z.string().trim().min(1).max(100),
    imageDataUri: z
      .string()
      .max(500000)
      .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export async function executeAi(
  db: DatabaseSync,
  userId: string,
  kind: string,
  raw: unknown,
  maximum: number,
  now: number
) {
  if (!['fault', 'optimization', 'live'].includes(kind))
    throw new ApiError(404, 'NOT_FOUND', 'Analysis type not found.');
  const input =
    kind === 'fault'
      ? faultSchema.parse(raw)
      : kind === 'optimization'
        ? optimizationSchema.parse(raw)
        : liveSchema.parse(raw);
  if (!(
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENAI_API_KEY
  ))
    throw new ApiError(
      503,
      'AI_NOT_CONFIGURED',
      'AI analysis is not configured on this server.'
    );
  reserveAnalysis(db, userId, maximum, now);
  try {
    if (kind === 'fault') {
      const { faultDetectionAndPrediction } =
        await import('@/ai/flows/fault-detection-and-prediction');
      return await faultDetectionAndPrediction(
        input as z.infer<typeof faultSchema>
      );
    }
    if (kind === 'optimization') {
      const { optimizeFactoryConfig } =
        await import('@/ai/flows/optimize-factory-config');
      return await optimizeFactoryConfig(
        input as z.infer<typeof optimizationSchema>
      );
    }
    const { liveErgonomicsAnalysis } =
      await import('@/ai/flows/live-ergonomics-analysis-flow');
    return await liveErgonomicsAnalysis(input as z.infer<typeof liveSchema>);
  } catch {
    throw new ApiError(
      502,
      'AI_PROVIDER_ERROR',
      'The AI provider could not complete this analysis.'
    );
  }
}
