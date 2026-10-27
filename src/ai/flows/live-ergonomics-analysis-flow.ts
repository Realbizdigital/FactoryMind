'use server';
/**
 * @fileOverview A Genkit flow for analyzing ergonomics from a single image frame in real-time.
 *
 * This flow takes a single image of an operator at a workstation and analyzes it to identify
 * potential ergonomic issues.
 *
 * - liveErgonomicsAnalysis - The main function to trigger the analysis.
 * - LiveErgonomicsAnalysisInput - The input type for the liveErgonomicsAnalysis function.
 * - LiveErgonomicsAnalysisOutput - The return type for the liveErgonomicsAnalysis function.
 */

import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const LiveErgonomicsAnalysisInputSchema = z.object({
  workstationId: z
    .string()
    .describe('The ID of the workstation being analyzed.'),
  imageDataUri: z
    .string()
    .describe(
      "A single image frame of the operator at the workstation, as a data URI that must include a MIME type and use Base64 encoding. Expected format: 'data:<mimetype>;base64,<encoded_data>'."
    ),
});
export type LiveErgonomicsAnalysisInput = z.infer<
  typeof LiveErgonomicsAnalysisInputSchema
>;

const LiveErgonomicsAnalysisOutputSchema = z.object({
  postureDescription: z
    .string()
    .describe(
      "A brief, real-time description of the operator's current posture."
    ),
  immediateRisks: z
    .array(z.string())
    .describe(
      'A list of any immediate ergonomic risks detected in the current frame (e.g., "Over-reaching", "Neck bent").'
    ),
  isOptimal: z
    .boolean()
    .describe(
      'Whether the current posture is considered ergonomically optimal.'
    ),
});
export type LiveErgonomicsAnalysisOutput = z.infer<
  typeof LiveErgonomicsAnalysisOutputSchema
>;

export async function liveErgonomicsAnalysis(
  input: LiveErgonomicsAnalysisInput
): Promise<LiveErgonomicsAnalysisOutput> {
  return liveErgonomicsAnalysisFlow(input);
}

const prompt = ai.definePrompt({
  name: 'liveErgonomicsAnalysisPrompt',
  input: { schema: LiveErgonomicsAnalysisInputSchema },
  output: { schema: LiveErgonomicsAnalysisOutputSchema },
  prompt: `You are an expert ergonomist AI providing real-time feedback. Your task is to analyze a single snapshot (image frame) of an operator at a workstation and provide an immediate ergonomic assessment. The analysis must be extremely fast.

Analyze the image provided from Workstation {{{workstationId}}}.

Image: {{media url=imageDataUri}}

Based on this single frame, perform the following analysis:
1.  **Describe Posture:** Briefly describe the operator's current posture in one short sentence.
2.  **Identify Immediate Risks:** List any clear ergonomic risks visible in this exact moment. Focus on major issues like awkward angles, over-reaching, or poor head/neck position. If none, return an empty array.
3.  **Assess Optimality:** State if the current posture is 'optimal' or not. This should be a simple boolean (true/false).

Your response must be concise and in the required structured format. Prioritize speed and immediate feedback over a deep, comprehensive analysis.`,
});

const liveErgonomicsAnalysisFlow = ai.defineFlow(
  {
    name: 'liveErgonomicsAnalysisFlow',
    inputSchema: LiveErgonomicsAnalysisInputSchema,
    outputSchema: LiveErgonomicsAnalysisOutputSchema,
  },
  async (input) => {
    const { output } = await prompt(input);
    return output!;
  }
);
