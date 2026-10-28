'use server';
/**
 * @fileOverview A Genkit flow for analyzing ergonomics in a factory workstation.
 *
 * This flow takes a video of an operator at a workstation and analyzes it to identify
 * ergonomic risks, assess fatigue levels, and suggest improvements.
 *
 * - ergonomicsAnalysis - The main function to trigger the analysis.
 * - ErgonomicsAnalysisInput - The input type for the ergonomicsAnalysis function.
 * - ErgonomicsAnalysisOutput - The return type for the ergonomicsAnalysis function.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const ErgonomicsAnalysisInputSchema = z.object({
  workstationId: z
    .string()
    .describe('The ID of the workstation being analyzed.'),
  operatorId: z.string().describe('The ID of the operator in the video.'),
  videoDataUri: z
    .string()
    .describe(
      "A video of the operator at the workstation, as a data URI that must include a MIME type and use Base64 encoding. Expected format: 'data:<mimetype>;base64,<encoded_data>'."
    ),
});
export type ErgonomicsAnalysisInput = z.infer<
  typeof ErgonomicsAnalysisInputSchema
>;

const ErgonomicsAnalysisOutputSchema = z.object({
  ergonomicScore: z
    .number()
    .min(0)
    .max(100)
    .describe('An overall ergonomics score from 0 (poor) to 100 (excellent).'),
  riskFactors: z
    .array(
      z.object({
        type: z
          .string()
          .describe(
            'The type of ergonomic risk (e.g., "Awkward Posture", "Repetitive Motion", "Forceful Exertion").'
          ),
        description: z
          .string()
          .describe('A detailed description of the identified risk.'),
        severity: z
          .enum(['Low', 'Medium', 'High'])
          .describe('The severity level of the risk.'),
        timestamp: z
          .string()
          .describe(
            'The approximate timestamp in the video where the risk occurs (e.g., "0:15-0:22").'
          ),
      })
    )
    .describe('A list of identified ergonomic risk factors.'),
  fatigueLevel: z
    .enum(['Low', 'Moderate', 'High', 'Very High'])
    .describe('The assessed fatigue level of the operator.'),
  suggestions: z
    .array(z.string())
    .describe(
      'A list of actionable suggestions to improve ergonomics and reduce risk.'
    ),
});
export type ErgonomicsAnalysisOutput = z.infer<
  typeof ErgonomicsAnalysisOutputSchema
>;

export async function ergonomicsAnalysis(
  input: ErgonomicsAnalysisInput
): Promise<ErgonomicsAnalysisOutput> {
  return ergonomicsAnalysisFlow(input);
}

const prompt = ai.definePrompt({
  name: 'ergonomicsAnalysisPrompt',
  input: { schema: ErgonomicsAnalysisInputSchema },
  output: { schema: ErgonomicsAnalysisOutputSchema },
  prompt: `You are an expert ergonomist and AI, specializing in workplace safety and efficiency in industrial settings. Your task is to analyze a video of an operator at a workstation and provide a detailed ergonomic assessment.

Analyze the video provided for Operator {{{operatorId}}} at Workstation {{{workstationId}}}.

Video: {{media url=videoDataUri}}

Based on the video, perform the following analysis:
1.  **Calculate an Ergonomic Score:** Provide a score from 0 to 100, where 100 is perfect ergonomic form.
2.  **Identify Risk Factors:** Detail any specific risks observed, such as awkward postures (e.g., reaching, bending, twisting), repetitive motions, or forceful exertions. For each risk, specify its type, severity, and the timestamp in the video.
3.  **Assess Fatigue Level:** Based on movement speed, posture, and consistency, estimate the operator's fatigue level.
4.  **Provide Suggestions:** Offer concrete, actionable recommendations to improve the workstation setup, tool usage, or task sequence to mitigate the identified risks.

Your response must be in a structured format.`,
});

const ergonomicsAnalysisFlow = ai.defineFlow(
  {
    name: 'ergonomicsAnalysisFlow',
    inputSchema: ErgonomicsAnalysisInputSchema,
    outputSchema: ErgonomicsAnalysisOutputSchema,
  },
  async (input) => {
    const { output } = await prompt(input);
    return output!;
  }
);
