import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
const mocks = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));
vi.mock('@/app/actions/factory', () => ({
  runLiveErgonomicsAnalysis: vi.fn(),
}));
import { runLiveErgonomicsAnalysis } from '@/app/actions/factory';
import {
  useLiveAnalysis,
  ANALYSIS_DELAY_MS,
  MAX_SESSION_CALLS,
} from './use-live-analysis';
const output = {
  postureDescription: 'Upright',
  immediateRisks: [],
  isOptimal: true,
};
let getUserMedia: ReturnType<typeof vi.fn>;
let stop: ReturnType<typeof vi.fn>;
let stream: MediaStream;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  stop = vi.fn();
  stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  getUserMedia = vi.fn().mockResolvedValue(stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/jpeg;base64,YQ=='
  );
  vi.mocked(runLiveErgonomicsAnalysis).mockResolvedValue(output);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function setup() {
  const hook = renderHook(useLiveAnalysis);
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  Object.defineProperty(video, 'videoWidth', {
    configurable: true,
    value: 1920,
  });
  Object.defineProperty(video, 'videoHeight', {
    configurable: true,
    value: 1080,
  });
  Object.defineProperty(hook.result.current.videoRef, 'current', {
    configurable: true,
    writable: true,
    value: video,
  });
  Object.defineProperty(hook.result.current.canvasRef, 'current', {
    configurable: true,
    writable: true,
    value: canvas,
  });
  return { ...hook, video, canvas };
}
it('does not request camera access or send frames on mount', () => {
  setup();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(runLiveErgonomicsAnalysis).not.toHaveBeenCalled();
});
it('stops an already-open stream on unmount', async () => {
  const hook = setup();
  await act(async () => hook.result.current.startCamera());
  hook.unmount();
  expect(stop).toHaveBeenCalledOnce();
});
it('closes streams that arrive after navigation', async () => {
  let resolve!: (stream: MediaStream) => void;
  getUserMedia.mockReturnValue(
    new Promise<MediaStream>((done) => {
      resolve = done;
    })
  );
  const hook = setup();
  let pending!: Promise<void>;
  act(() => {
    pending = hook.result.current.startCamera();
  });
  hook.unmount();
  await act(async () => {
    resolve(stream);
    await pending;
  });
  expect(stop).toHaveBeenCalledOnce();
});
it('never overlaps provider calls and discards a result after stop', async () => {
  let resolve!: (value: typeof output) => void;
  vi.mocked(runLiveErgonomicsAnalysis).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    })
  );
  const hook = setup();
  await act(async () => hook.result.current.startCamera());
  act(() => hook.result.current.startAnalysis());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20000);
  });
  expect(runLiveErgonomicsAnalysis).toHaveBeenCalledTimes(1);
  act(() => hook.result.current.stopAnalysis());
  act(() => hook.result.current.startAnalysis());
  expect(runLiveErgonomicsAnalysis).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolve(output);
  });
  expect(hook.result.current.analysisResult).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(runLiveErgonomicsAnalysis).toHaveBeenCalledTimes(1);
});
it('bounds the session and resizes high-resolution frames', async () => {
  const hook = setup();
  await act(async () => hook.result.current.startCamera());
  await act(async () => hook.result.current.startAnalysis());
  expect(hook.canvas.width).toBe(640);
  expect(hook.canvas.height).toBe(360);
  for (let index = 1; index < MAX_SESSION_CALLS; index++)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ANALYSIS_DELAY_MS);
    });
  expect(runLiveErgonomicsAnalysis).toHaveBeenCalledTimes(MAX_SESSION_CALLS);
  expect(hook.result.current.isAnalyzing).toBe(false);
  expect(hook.result.current.callCount).toBe(MAX_SESSION_CALLS);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(runLiveErgonomicsAnalysis).toHaveBeenCalledTimes(MAX_SESSION_CALLS);
});
it('turns off the camera and analysis when the tab is hidden', async () => {
  const hook = setup();
  await act(async () => hook.result.current.startCamera());
  await act(async () => hook.result.current.startAnalysis());
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(stop).toHaveBeenCalledOnce();
  expect(hook.result.current.isAnalyzing).toBe(false);
  expect(hook.result.current.isCameraOn).toBe(false);
});
it('stops without a retry loop after provider failure', async () => {
  vi.mocked(runLiveErgonomicsAnalysis).mockRejectedValue(new Error('offline'));
  const hook = setup();
  await act(async () => hook.result.current.startCamera());
  await act(async () => hook.result.current.startAnalysis());
  expect(hook.result.current.isAnalyzing).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60000);
  });
  expect(runLiveErgonomicsAnalysis).toHaveBeenCalledOnce();
});
it('does not send blank frames before the camera is ready', async () => {
  const hook = setup();
  Object.defineProperty(hook.video, 'videoWidth', { value: 0 });
  await act(async () => hook.result.current.startCamera());
  await act(async () => hook.result.current.startAnalysis());
  expect(runLiveErgonomicsAnalysis).not.toHaveBeenCalled();
  expect(hook.result.current.isAnalyzing).toBe(false);
});
it('allows retry after a denied camera request', async () => {
  getUserMedia.mockRejectedValueOnce(new Error('denied'));
  const hook = setup();
  await act(async () => hook.result.current.startCamera());
  expect(hook.result.current.isCameraOn).toBe(false);
  await act(async () => hook.result.current.startCamera());
  expect(hook.result.current.isCameraOn).toBe(true);
});
