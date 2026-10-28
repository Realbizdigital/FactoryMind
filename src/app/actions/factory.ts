'use server';

import {
  faultDetectionAndPrediction,
  type FaultDetectionAndPredictionOutput,
} from '@/ai/flows/fault-detection-and-prediction';
import {
  ergonomicsAnalysis,
  type ErgonomicsAnalysisOutput,
} from '@/ai/flows/ergonomics-analysis-flow';
import {
  liveErgonomicsAnalysis,
  type LiveErgonomicsAnalysisOutput,
} from '@/ai/flows/live-ergonomics-analysis-flow';
import {
  optimizeFactoryConfig,
  type OptimizeFactoryConfigOutput,
} from '@/ai/flows/optimize-factory-config';
import { z } from 'zod';
import { authorizeAnalysis } from '@/server/analysis-access';
import { ApiError } from '@/server/errors';

// Fault Detection
const FaultDetectionSchema = z.object({
  equipmentType: z
    .string()
    .trim()
    .min(1, 'Equipment type is required.')
    .max(100),
  sensorData: z
    .string()
    .max(10000)
    .refine(
      (val) => {
        try {
          const parsed = JSON.parse(val);
          return (
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            parsed !== null &&
            Object.keys(parsed).length > 0 &&
            Object.keys(parsed).length <= 64 &&
            Object.entries(parsed).every(
              ([key, value]) =>
                key.trim().length > 0 &&
                key.length <= 64 &&
                typeof value === 'number' &&
                Number.isFinite(value) &&
                Math.abs(value) <= 1e12
            )
          );
        } catch (e) {
          return false;
        }
      },
      {
        message:
          'Sensor data must be a JSON object with 1-64 named finite numeric readings.',
      }
    ),
});

type FaultDetectionState = {
  message: string;
  errors?: {
    equipmentType?: string[];
    sensorData?: string[];
  };
  data?: FaultDetectionAndPredictionOutput;
};

export async function runFaultDetection(
  prevState: FaultDetectionState,
  formData: FormData
): Promise<FaultDetectionState> {
  const validatedFields = FaultDetectionSchema.safeParse({
    equipmentType: formData.get('equipmentType'),
    sensorData: formData.get('sensorData'),
  });

  if (!validatedFields.success) {
    return {
      message: 'Invalid form data. Please check the fields and try again.',
      errors: validatedFields.error.flatten().fieldErrors,
    };
  }

  try {
    await authorizeAnalysis();
    const sensorDataParsed = JSON.parse(validatedFields.data.sensorData);
    const result = await faultDetectionAndPrediction({
      equipmentType: validatedFields.data.equipmentType,
      sensorData: sensorDataParsed,
      historicalMaintenanceData:
        'No verified maintenance history was provided.',
    });
    return { message: 'success', data: result };
  } catch (error) {
    if (error instanceof ApiError) return { message: error.message };
    console.error(
      JSON.stringify({
        event: 'factory_analysis_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      })
    );
    return { message: 'An unexpected error occurred during fault detection.' };
  }
}

// Optimization
const OptimizationSchema = z.object({
  optimizationGoals: z
    .array(
      z.enum([
        'Maximize Throughput',
        'Minimize Energy Consumption',
        'Improve Operator Ergonomics',
      ])
    )
    .min(1, 'Please select at least one optimization goal.')
    .max(3),
  constraints: z
    .string()
    .trim()
    .min(3, 'Please provide at least one constraint.')
    .max(5000),
});

type OptimizationState = {
  message: string;
  errors?: {
    optimizationGoals?: string[];
    constraints?: string[];
  };
  data?: OptimizeFactoryConfigOutput;
};

export async function runOptimization(
  prevState: OptimizationState,
  formData: FormData
): Promise<OptimizationState> {
  const validatedFields = OptimizationSchema.safeParse({
    optimizationGoals: formData.getAll('optimizationGoals'),
    constraints: formData.get('constraints'),
  });

  if (!validatedFields.success) {
    return {
      message: 'Invalid form data. Please check the fields and try again.',
      errors: validatedFields.error.flatten().fieldErrors,
    };
  }

  try {
    await authorizeAnalysis();
    // Mock data as per the AI flow input requirements
    const result = await optimizeFactoryConfig({
      realTimeData: JSON.stringify({
        temperature: 75.5,
        pressure: 1012,
        vibration: 0.02,
        cycle_time_ms: 850,
      }),
      aiModels: 'FactorySim-v2.1, EnergyPredict-v1.5, ErgoScore-v1.2',
      optimizationGoals: validatedFields.data.optimizationGoals,
      constraints: validatedFields.data.constraints,
    });
    return { message: 'success', data: result };
  } catch (error) {
    if (error instanceof ApiError) return { message: error.message };
    console.error(
      JSON.stringify({
        event: 'factory_analysis_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      })
    );
    return {
      message: 'An unexpected error occurred during optimization analysis.',
    };
  }
}

// Ergonomics Analysis
const ErgonomicsSchema = z.object({
  workstationId: z
    .string()
    .trim()
    .min(1, 'Workstation ID is required.')
    .max(100),
  videoFile: z
    .instanceof(File)
    .refine((file) => file.size > 0, 'Please upload a video file.')
    .refine((file) => file.size <= 500000, 'Video must be at most 500 KB.')
    .refine(
      (file) =>
        ['video/mp4', 'video/webm', 'video/quicktime'].includes(file.type),
      'Upload an MP4, WebM, or QuickTime video.'
    ),
});

type ErgonomicsState = {
  message: string;
  errors?: {
    workstationId?: string[];
    videoFile?: string[];
  };
  data?: ErgonomicsAnalysisOutput;
};

export async function runErgonomicsAnalysis(
  prevState: ErgonomicsState,
  formData: FormData
): Promise<ErgonomicsState> {
  const validatedFields = ErgonomicsSchema.safeParse({
    workstationId: formData.get('workstationId'),
    videoFile: formData.get('videoFile'),
  });

  if (!validatedFields.success) {
    return {
      message: 'Invalid form data. Please check the fields and try again.',
      errors: validatedFields.error.flatten().fieldErrors,
    };
  }

  try {
    await authorizeAnalysis();
    const file = validatedFields.data.videoFile;
    const buffer = await file.arrayBuffer();
    const videoDataUri = `data:${file.type};base64,${Buffer.from(buffer).toString('base64')}`;

    const result = await ergonomicsAnalysis({
      workstationId: validatedFields.data.workstationId,
      videoDataUri: videoDataUri,
      operatorId: `OP-${Math.floor(Math.random() * 900) + 100}`,
    });
    return { message: 'success', data: result };
  } catch (error) {
    if (error instanceof ApiError) return { message: error.message };
    console.error(
      JSON.stringify({
        event: 'factory_analysis_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      })
    );
    return {
      message: 'An unexpected error occurred during ergonomics analysis.',
    };
  }
}

// Live Ergonomics Analysis
export async function runLiveErgonomicsAnalysis(
  workstationId: string,
  imageDataUri: string
): Promise<LiveErgonomicsAnalysisOutput> {
  const input = z
    .object({
      workstationId: z.string().trim().min(1).max(100),
      imageDataUri: z
        .string()
        .max(500000)
        .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
    })
    .safeParse({ workstationId, imageDataUri });
  if (!input.success) throw new Error('Invalid live analysis input.');
  try {
    await authorizeAnalysis();
    const result = await liveErgonomicsAnalysis({
      workstationId: input.data.workstationId,
      imageDataUri: input.data.imageDataUri,
    });
    return result;
  } catch (error) {
    if (error instanceof ApiError) throw new Error(error.message);
    console.error(
      JSON.stringify({
        event: 'live_analysis_failed',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      })
    );
    // We throw the error so the client-side can handle it.
    // This is different from form actions where we return a state.
    throw new Error('An unexpected error occurred during live analysis.');
  }
}
