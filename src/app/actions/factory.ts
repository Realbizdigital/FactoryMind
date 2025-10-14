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
  type LiveErgonomicsAnalysisOutput 
} from '@/ai/flows/live-ergonomics-analysis-flow';
import { optimizeFactoryConfig, type OptimizeFactoryConfigOutput } from '@/ai/flows/optimize-factory-config';
import { z } from 'zod';

// Fault Detection
const FaultDetectionSchema = z.object({
  equipmentType: z.string().min(1, 'Equipment type is required.'),
  sensorData: z.string().refine(
    (val) => {
      try {
        const parsed = JSON.parse(val);
        return typeof parsed === 'object' && !Array.isArray(parsed) && parsed !== null;
      } catch (e) {
        return false;
      }
    },
    { message: 'Sensor data must be a valid JSON object string.' }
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

export async function runFaultDetection(prevState: FaultDetectionState, formData: FormData): Promise<FaultDetectionState> {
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
    const sensorDataParsed = JSON.parse(validatedFields.data.sensorData);
    const result = await faultDetectionAndPrediction({
      equipmentType: validatedFields.data.equipmentType,
      sensorData: sensorDataParsed,
      historicalMaintenanceData: 'No major repairs in the last 12 months. Regular lubrication schedule followed.',
    });
    return { message: 'success', data: result };
  } catch (error) {
    console.error(error);
    return { message: 'An unexpected error occurred during fault detection.' };
  }
}

// Optimization
const OptimizationSchema = z.object({
  optimizationGoals: z.string().min(3, 'Please provide at least one optimization goal.'),
  constraints: z.string().min(3, 'Please provide at least one constraint.'),
});

type OptimizationState = {
  message: string;
  errors?: {
    optimizationGoals?: string[];
    constraints?: string[];
  };
  data?: OptimizeFactoryConfigOutput;
};

export async function runOptimization(prevState: OptimizationState, formData: FormData): Promise<OptimizationState> {
  const validatedFields = OptimizationSchema.safeParse({
    optimizationGoals: formData.get('optimizationGoals'),
    constraints: formData.get('constraints'),
  });

  if (!validatedFields.success) {
    return {
      message: 'Invalid form data. Please check the fields and try again.',
      errors: validatedFields.error.flatten().fieldErrors,
    };
  }

  try {
    const goals = validatedFields.data.optimizationGoals.split(',').map((g) => g.trim());

    // Mock data as per the AI flow input requirements
    const result = await optimizeFactoryConfig({
      realTimeData: JSON.stringify({ temperature: 75.5, pressure: 1012, vibration: 0.02, cycle_time_ms: 850 }),
      aiModels: 'FactorySim-v2.1, EnergyPredict-v1.5, ErgoScore-v1.2',
      optimizationGoals: goals,
      constraints: validatedFields.data.constraints,
    });
    return { message: 'success', data: result };
  } catch (error) {
    console.error(error);
    return { message: 'An unexpected error occurred during optimization analysis.' };
  }
}

// Ergonomics Analysis
const ErgonomicsSchema = z.object({
  workstationId: z.string().min(1, 'Workstation ID is required.'),
  videoFile: z.instanceof(File).refine(file => file.size > 0, 'Please upload a video file.'),
});


type ErgonomicsState = {
  message: string;
  errors?: {
    workstationId?: string[];
    videoFile?: string[];
  };
  data?: ErgonomicsAnalysisOutput;
}

export async function runErgonomicsAnalysis(prevState: ErgonomicsState, formData: FormData): Promise<ErgonomicsState> {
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
    const file = validatedFields.data.videoFile;
    const buffer = await file.arrayBuffer();
    const videoDataUri = `data:${file.type};base64,${Buffer.from(buffer).toString('base64')}`;

    const result = await ergonomicsAnalysis({
        workstationId: validatedFields.data.workstationId,
        videoDataUri: videoDataUri,
        operatorId: `OP-${Math.floor(Math.random() * 900) + 100}`
    });
    return { message: 'success', data: result };
  } catch (error) {
    console.error(error);
    return { message: 'An unexpected error occurred during ergonomics analysis.' };
  }
}

// Live Ergonomics Analysis
export async function runLiveErgonomicsAnalysis(workstationId: string, imageDataUri: string): Promise<LiveErgonomicsAnalysisOutput> {
    try {
      const result = await liveErgonomicsAnalysis({
        workstationId,
        imageDataUri,
      });
      return result;
    } catch (error) {
      console.error('Error in live ergonomics analysis:', error);
      // We throw the error so the client-side can handle it.
      // This is different from form actions where we return a state.
      throw new Error('An unexpected error occurred during live analysis.');
    }
}
