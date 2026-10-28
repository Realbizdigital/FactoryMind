vi.mock('@/server/analysis-access', () => ({ authorizeAnalysis: vi.fn() }));
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/ai/flows/optimize-factory-config', () => ({
  optimizeFactoryConfig: vi.fn(),
}));
vi.mock('@/ai/flows/ergonomics-analysis-flow', () => ({
  ergonomicsAnalysis: vi.fn(),
}));
vi.mock('@/ai/flows/live-ergonomics-analysis-flow', () => ({
  liveErgonomicsAnalysis: vi.fn(),
}));
vi.mock('@/ai/flows/fault-detection-and-prediction', () => ({
  faultDetectionAndPrediction: vi.fn(),
}));
import { authorizeAnalysis } from '@/server/analysis-access';
import { ApiError } from '@/server/errors';
import { optimizeFactoryConfig } from '@/ai/flows/optimize-factory-config';
import { ergonomicsAnalysis } from '@/ai/flows/ergonomics-analysis-flow';
import { liveErgonomicsAnalysis } from '@/ai/flows/live-ergonomics-analysis-flow';
import { faultDetectionAndPrediction } from '@/ai/flows/fault-detection-and-prediction';
import {
  runOptimization,
  runErgonomicsAnalysis,
  runFaultDetection,
  runLiveErgonomicsAnalysis,
} from './factory';
const previous = { message: '' };
function form(values: Record<string, string | File>) {
  const data = new FormData();
  Object.entries(values).forEach(([key, value]) => data.append(key, value));
  return data;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
describe('optimization', () => {
  const valid = () =>
    form({
      optimizationGoals: 'Maximize Throughput',
      constraints: 'Keep quality above 98%',
    });
  it('passes validated goals and returns the flow result', async () => {
    const result = {
      suggestedConfig: 'Reduce idle time',
      predictedThroughput: 10,
      predictedEnergyConsumption: 5,
      predictedErgonomicsScore: 90,
      analysisReport: 'Report',
    };
    vi.mocked(optimizeFactoryConfig).mockResolvedValue(result);
    expect(await runOptimization(previous, valid())).toEqual({
      message: 'success',
      data: result,
    });
    expect(optimizeFactoryConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        optimizationGoals: ['Maximize Throughput'],
        constraints: 'Keep quality above 98%',
      })
    );
  });
  it.each(['', '   ', 'x'.repeat(5001)])(
    'rejects invalid constraints',
    async (constraints) => {
      const result = await runOptimization(
        previous,
        form({ optimizationGoals: 'Maximize Throughput', constraints })
      );
      expect(result.errors?.constraints).toBeDefined();
      expect(optimizeFactoryConfig).not.toHaveBeenCalled();
    }
  );
  it('rejects arbitrary goals', async () => {
    expect(
      (
        await runOptimization(
          previous,
          form({
            optimizationGoals: 'arbitrary',
            constraints: 'valid constraint',
          })
        )
      ).errors?.optimizationGoals
    ).toBeDefined();
  });
  it('hides provider errors', async () => {
    vi.mocked(optimizeFactoryConfig).mockRejectedValue(
      new Error('secret provider detail')
    );
    expect((await runOptimization(previous, valid())).message).toBe(
      'An unexpected error occurred during optimization analysis.'
    );
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      'secret provider detail'
    );
  });
});
describe('fault detection', () => {
  it.each(['null', '[]', 'broken'])(
    'rejects non-object sensor JSON',
    async (sensorData) => {
      expect(
        (
          await runFaultDetection(
            previous,
            form({ equipmentType: 'Motor', sensorData })
          )
        ).errors?.sensorData
      ).toBeDefined();
      expect(faultDetectionAndPrediction).not.toHaveBeenCalled();
    }
  );
  it('parses sensor readings', async () => {
    await runFaultDetection(
      previous,
      form({ equipmentType: 'Motor', sensorData: '{"temperature":75}' })
    );
    expect(faultDetectionAndPrediction).toHaveBeenCalledWith(
      expect.objectContaining({ sensorData: { temperature: 75 } })
    );
  });
  it('handles provider failures', async () => {
    vi.mocked(faultDetectionAndPrediction).mockRejectedValue(
      new Error('offline')
    );
    expect(
      (
        await runFaultDetection(
          previous,
          form({ equipmentType: 'Motor', sensorData: '{"temperature":75}' })
        )
      ).message
    ).toContain('unexpected error');
  });
});
describe('ergonomics', () => {
  it('rejects missing inputs', async () => {
    expect(
      (await runErgonomicsAnalysis(previous, new FormData())).errors
        ?.workstationId
    ).toBeDefined();
    expect(ergonomicsAnalysis).not.toHaveBeenCalled();
  });
  it.each([
    new File([], 'empty.mp4', { type: 'video/mp4' }),
    new File(['text'], 'file.txt', { type: 'text/plain' }),
    new File([new Uint8Array(500001)], 'large.mp4', { type: 'video/mp4' }),
  ])('rejects invalid videos', async (videoFile) => {
    expect(
      (
        await runErgonomicsAnalysis(
          previous,
          form({ workstationId: 'WS-1', videoFile })
        )
      ).errors?.videoFile
    ).toBeDefined();
    expect(ergonomicsAnalysis).not.toHaveBeenCalled();
  });
  it('encodes a valid video and returns analysis', async () => {
    const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new TextEncoder().encode('video').buffer,
    });
    const result = {
      ergonomicScore: 80,
      riskFactors: [],
      fatigueLevel: 'Low' as const,
      suggestions: [],
    };
    vi.mocked(ergonomicsAnalysis).mockResolvedValue(result);
    expect(
      await runErgonomicsAnalysis(
        previous,
        form({ workstationId: 'WS-1', videoFile: file })
      )
    ).toEqual({ message: 'success', data: result });
    expect(ergonomicsAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        videoDataUri: 'data:video/mp4;base64,dmlkZW8=',
      })
    );
  });
  it('handles unreadable uploads', async () => {
    const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => {
        throw new Error('read failed');
      },
    });
    expect(
      (
        await runErgonomicsAnalysis(
          previous,
          form({ workstationId: 'WS-1', videoFile: file })
        )
      ).message
    ).toContain('unexpected error');
  });
  it('rejects invalid live input before calling AI', async () => {
    await expect(
      runLiveErgonomicsAnalysis('', 'https://example.com')
    ).rejects.toThrow('Invalid live analysis input');
    expect(liveErgonomicsAnalysis).not.toHaveBeenCalled();
  });
  it('passes valid live snapshots', async () => {
    await runLiveErgonomicsAnalysis('WS-1', 'data:image/jpeg;base64,YQ==');
    expect(liveErgonomicsAnalysis).toHaveBeenCalledWith({
      workstationId: 'WS-1',
      imageDataUri: 'data:image/jpeg;base64,YQ==',
    });
  });
  it('sanitizes live provider failures', async () => {
    vi.mocked(liveErgonomicsAnalysis).mockRejectedValue(
      new Error('provider secret')
    );
    await expect(
      runLiveErgonomicsAnalysis('WS-1', 'data:image/png;base64,YQ==')
    ).rejects.toThrow('An unexpected error occurred during live analysis.');
  });
});

it('handles non-Error provider rejections without logging their contents', async () => {
  vi.mocked(optimizeFactoryConfig).mockRejectedValue('sensitive value');
  await runOptimization(
    previous,
    form({
      optimizationGoals: 'Maximize Throughput',
      constraints: 'Keep quality high',
    })
  );
  expect(console.error).toHaveBeenCalledWith(
    JSON.stringify({
      event: 'factory_analysis_failed',
      errorType: 'UnknownError',
    })
  );
});

it.each([
  '{}',
  '{"temperature":"hot"}',
  '{"temperature":null}',
  '{"temperature":1e400}',
  '{"":1}',
  JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 65 }, (_, index) => [`sensor${index}`, index])
    )
  ),
])(
  'rejects sensor data that violates the numeric flow contract: %s',
  async (sensorData) => {
    const result = await runFaultDetection(
      previous,
      form({ equipmentType: 'Motor', sensorData })
    );
    expect(result.errors?.sensorData).toBeDefined();
    expect(faultDetectionAndPrediction).not.toHaveBeenCalled();
  }
);

describe('paid action authorization', () => {
  it('blocks fault and optimization provider calls for signed-out users', async () => {
    vi.mocked(authorizeAnalysis).mockRejectedValue(
      new ApiError(401, 'AUTH_REQUIRED', 'Sign in to run AI analysis.')
    );
    expect(
      (
        await runFaultDetection(
          previous,
          form({ equipmentType: 'Motor', sensorData: '{"temperature":75}' })
        )
      ).message
    ).toBe('Sign in to run AI analysis.');
    expect(
      (
        await runOptimization(
          previous,
          form({
            optimizationGoals: 'Maximize Throughput',
            constraints: 'Keep quality high',
          })
        )
      ).message
    ).toBe('Sign in to run AI analysis.');
    expect(faultDetectionAndPrediction).not.toHaveBeenCalled();
    expect(optimizeFactoryConfig).not.toHaveBeenCalled();
  });
  it('blocks video work before buffering when the budget is exhausted', async () => {
    vi.mocked(authorizeAnalysis).mockRejectedValue(
      new ApiError(429, 'RATE_LIMITED', 'Request budget exhausted.')
    );
    const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' });
    expect(
      (
        await runErgonomicsAnalysis(
          previous,
          form({ workstationId: 'WS-1', videoFile: file })
        )
      ).message
    ).toBe('Request budget exhausted.');
    expect(ergonomicsAnalysis).not.toHaveBeenCalled();
  });
  it('rejects live analysis without consuming provider work when access fails', async () => {
    vi.mocked(authorizeAnalysis).mockRejectedValue(
      new ApiError(401, 'AUTH_REQUIRED', 'Sign in to run AI analysis.')
    );
    await expect(
      runLiveErgonomicsAnalysis('WS-1', 'data:image/jpeg;base64,YQ==')
    ).rejects.toThrow('Sign in to run AI analysis.');
    expect(liveErgonomicsAnalysis).not.toHaveBeenCalled();
  });
});
