'use server';

/**
 * @fileOverview This file defines a Genkit flow for optimizing factory configurations based on real-time data and AI models.
 *
 * The flow analyzes 'what-if' scenarios to improve throughput, reduce energy consumption, and enhance operator ergonomics.
 *
 * - optimizeFactoryConfig - The main function to trigger the optimization flow.
 * - OptimizeFactoryConfigInput - The input type for the optimizeFactoryConfig function.
 * - OptimizeFactoryConfigOutput - The output type for the optimizeFactoryConfig function.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const OptimizeFactoryConfigInputSchema = z.object({
  realTimeData: z
    .string()
    .describe(
      'Real-time data from the factory, including sensor readings, control signals, etc.'
    ),
  aiModels: z
    .string()
    .describe(
      'AI models for simulating factory operations and predicting outcomes.'
    ),
  optimizationGoals: z
    .array(z.string())
    .describe(
      'A list of optimization goals, such as maximizing throughput, minimizing energy consumption, and improving operator ergonomics.'
    ),
  constraints: z
    .string()
    .describe(
      'Constraints on the optimization, such as physical limitations of the factory.'
    ),
});
export type OptimizeFactoryConfigInput = z.infer<
  typeof OptimizeFactoryConfigInputSchema
>;

const OptimizeFactoryConfigOutputSchema = z.object({
  suggestedConfig: z
    .string()
    .describe(
      'The suggested factory configuration to optimize the specified goals.'
    ),
  predictedThroughput: z
    .number()
    .describe(
      'The predicted throughput of the factory with the suggested configuration.'
    ),
  predictedEnergyConsumption: z
    .number()
    .describe(
      'The predicted energy consumption of the factory with the suggested configuration.'
    ),
  predictedErgonomicsScore: z
    .number()
    .describe(
      'The predicted ergonomics score of the factory with the suggested configuration.'
    ),
  analysisReport: z
    .string()
    .describe('A detailed analysis report of the optimization scenario.'),
});
export type OptimizeFactoryConfigOutput = z.infer<
  typeof OptimizeFactoryConfigOutputSchema
>;

export async function optimizeFactoryConfig(
  input: OptimizeFactoryConfigInput
): Promise<OptimizeFactoryConfigOutput> {
  return optimizeFactoryConfigFlow(input);
}

const prompt = ai.definePrompt({
  name: 'optimizeFactoryConfigPrompt',
  input: { schema: OptimizeFactoryConfigInputSchema },
  output: { schema: OptimizeFactoryConfigOutputSchema },
  prompt: `You are an AI-driven optimization tool for factory configurations.

You will analyze the provided real-time data, AI models, optimization goals, and constraints to suggest an optimized factory configuration.

Real-time Data: {{{realTimeData}}}
AI Models: {{{aiModels}}}
Optimization Goals: {{{optimizationGoals}}}
Constraints: {{{constraints}}}

Based on this information, provide the suggested configuration, predicted throughput, predicted energy consumption, predicted ergonomics score, and a detailed analysis report.

Respond in a detailed, professional manner with clear explanations.

`,
});

const optimizeFactoryConfigFlow = ai.defineFlow(
  {
    name: 'optimizeFactoryConfigFlow',
    inputSchema: OptimizeFactoryConfigInputSchema,
    outputSchema: OptimizeFactoryConfigOutputSchema,
  },
  async (input) => {
    const { output } = await prompt(input);
    return output!;
  }
);
