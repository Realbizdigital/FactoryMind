'use server';

/**
 * @fileOverview This file defines a Genkit flow for fault detection and prediction in a factory setting.
 *
 * It includes:
 * - `faultDetectionAndPrediction`: An asynchronous function that takes real-time data and returns fault predictions and remaining useful life estimates.
 * - `FaultDetectionAndPredictionInput`: The input schema for the `faultDetectionAndPrediction` function.
 * - `FaultDetectionAndPredictionOutput`: The output schema for the `faultDetectionAndPrediction` function.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const FaultDetectionAndPredictionInputSchema = z.object({
  sensorData: z
    .record(z.string(), z.number())
    .describe('Real-time sensor data from factory equipment.'),
  equipmentType: z.string().describe('The type of equipment being monitored.'),
  historicalMaintenanceData: z
    .string()
    .optional()
    .describe('Historical maintenance records for the equipment (optional).'),
});
export type FaultDetectionAndPredictionInput = z.infer<
  typeof FaultDetectionAndPredictionInputSchema
>;

const FaultDetectionAndPredictionOutputSchema = z.object({
  faultDetected: z.boolean().describe('Whether a fault has been detected.'),
  faultDescription: z.string().describe('A description of the detected fault.'),
  predictedRemainingUsefulLife: z
    .string()
    .describe('The predicted remaining useful life of the equipment.'),
  confidenceLevel: z
    .number()
    .min(0)
    .max(1)
    .describe('The confidence level of the prediction (0-1).'),
  suggestedActions: z
    .string()
    .describe('Suggested actions to mitigate the fault.'),
});
export type FaultDetectionAndPredictionOutput = z.infer<
  typeof FaultDetectionAndPredictionOutputSchema
>;

export async function faultDetectionAndPrediction(
  input: FaultDetectionAndPredictionInput
): Promise<FaultDetectionAndPredictionOutput> {
  return faultDetectionAndPredictionFlow(input);
}

const faultDetectionAndPredictionPrompt = ai.definePrompt({
  name: 'faultDetectionAndPredictionPrompt',
  input: { schema: FaultDetectionAndPredictionInputSchema },
  output: { schema: FaultDetectionAndPredictionOutputSchema },
  prompt: `You are an expert in analyzing factory equipment data to detect faults and predict remaining useful life.

  Analyze the provided sensor data from the {{{equipmentType}}} equipment to determine if any faults are present and predict the remaining useful life.
  Consider any historical maintenance data provided to improve your analysis.

  Sensor Data: {{{sensorData}}}
  Historical Maintenance Data (if available): {{{historicalMaintenanceData}}}

  Based on your analysis, provide the following information:
  - faultDetected: true if a fault is detected, false otherwise.
  - faultDescription: A detailed description of the detected fault.
  - predictedRemainingUsefulLife: An estimate of the remaining useful life of the equipment (e.g., "6 months", "1 year", "N/A if no fault detected").
  - confidenceLevel: A number between 0 and 1 indicating the confidence level of your prediction.
  - suggestedActions: Actions to take to mitigate the fault and extend the equipment's life.
  
  Ensure that the output is formatted according to the FaultDetectionAndPredictionOutputSchema Zod schema, with Zod descriptions being passed to the prompt to request for output to be in a specific format.
  Remember that faultDescription and predictedRemainingUsefulLife should still provide useful information even if a fault is not detected.
  `,
});

const faultDetectionAndPredictionFlow = ai.defineFlow(
  {
    name: 'faultDetectionAndPredictionFlow',
    inputSchema: FaultDetectionAndPredictionInputSchema,
    outputSchema: FaultDetectionAndPredictionOutputSchema,
  },
  async (input) => {
    const { output } = await faultDetectionAndPredictionPrompt(input);
    return output!;
  }
);
