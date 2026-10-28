// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/ai/flows/fault-detection-and-prediction', () => ({
  faultDetectionAndPrediction: vi.fn(),
}));
vi.mock('@/ai/flows/optimize-factory-config', () => ({
  optimizeFactoryConfig: vi.fn(),
}));
vi.mock('@/ai/flows/live-ergonomics-analysis-flow', () => ({
  liveErgonomicsAnalysis: vi.fn(),
}));
import { faultDetectionAndPrediction } from '@/ai/flows/fault-detection-and-prediction';
import { optimizeFactoryConfig } from '@/ai/flows/optimize-factory-config';
import { liveErgonomicsAnalysis } from '@/ai/flows/live-ergonomics-analysis-flow';
import { backendFixture } from '@/test/backend-fixtures';
import { analysisUsage, reserveAnalysis } from './rate-limit';
let fixture: Awaited<ReturnType<typeof backendFixture>>;
const fault = { equipmentType: 'Motor', sensorData: { temperature: 75 } };
beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await backendFixture();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.stubEnv('GOOGLE_GENAI_API_KEY', 'test-only-key');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GOOGLE_API_KEY', '');
});
afterEach(() => {
  fixture.db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it('runs validated AI requests and reserves before provider work', async () => {
  vi.mocked(faultDetectionAndPrediction).mockResolvedValue({
    faultDetected: false,
    faultDescription: 'No fault',
    predictedRemainingUsefulLife: 'Unknown',
    confidenceLevel: 0.5,
    suggestedActions: 'Inspect regularly',
  });
  const response = await fixture.request('/analysis/fault', {
    method: 'POST',
    body: fault,
  });
  expect(response.status).toBe(200);
  expect(faultDetectionAndPrediction).toHaveBeenCalledWith(fault);
  expect(
    analysisUsage(fixture.db, fixture.alice.id, 10, fixture.now()).used
  ).toBe(1);
});
it('does not consume AI budget for invalid payloads or missing keys', async () => {
  expect(
    (
      await fixture.request('/analysis/fault', {
        method: 'POST',
        body: { ...fault, sensorData: { temperature: 'hot' } },
      })
    ).status
  ).toBe(400);
  vi.stubEnv('GOOGLE_GENAI_API_KEY', '');
  expect(
    (await fixture.request('/analysis/fault', { method: 'POST', body: fault }))
      .status
  ).toBe(503);
  expect(
    analysisUsage(fixture.db, fixture.alice.id, 10, fixture.now()).used
  ).toBe(0);
  expect(faultDetectionAndPrediction).not.toHaveBeenCalled();
});
it('keeps failed provider attempts counted and hides provider exceptions', async () => {
  vi.mocked(faultDetectionAndPrediction).mockRejectedValue(
    new Error('private provider detail and key')
  );
  const response = await fixture.request('/analysis/fault', {
    method: 'POST',
    body: fault,
  });
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain('private provider');
  expect(
    analysisUsage(fixture.db, fixture.alice.id, 10, fixture.now()).used
  ).toBe(1);
});
it('shares request reservations with other backend entry points', async () => {
  for (let index = 0; index < 6; index++)
    reserveAnalysis(fixture.db, fixture.alice.id, 10, fixture.now());
  const response = await fixture.request('/analysis/fault', {
    method: 'POST',
    body: fault,
  });
  expect(response.status).toBe(429);
  expect(faultDetectionAndPrediction).not.toHaveBeenCalled();
});
it('supports the optimization and live contracts without saving media', async () => {
  vi.mocked(optimizeFactoryConfig).mockResolvedValue({
    suggestedConfig: 'Plan',
    predictedThroughput: 100,
    predictedEnergyConsumption: 20,
    predictedErgonomicsScore: 80,
    analysisReport: 'Report',
  });
  const response = await fixture.request('/analysis/optimization', {
    method: 'POST',
    body: {
      realTimeData: '{"temperature":75}',
      aiModels: 'Factory model',
      optimizationGoals: ['Maximize Throughput'],
      constraints: 'Keep quality high',
    },
  });
  expect(response.status).toBe(200);
  vi.mocked(liveErgonomicsAnalysis).mockResolvedValue({
    postureDescription: 'Upright',
    immediateRisks: [],
    isOptimal: true,
  });
  expect(
    (
      await fixture.request('/analysis/live', {
        method: 'POST',
        body: {
          workstationId: 'WS-1',
          imageDataUri: 'data:image/jpeg;base64,YQ==',
        },
      })
    ).status
  ).toBe(200);
  expect(fixture.db.prepare('SELECT * FROM reports').all()).toHaveLength(0);
  expect(fixture.db.prepare('SELECT * FROM telemetry').all()).toHaveLength(0);
});
