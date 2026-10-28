'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { runLiveErgonomicsAnalysis } from '@/app/actions/factory';
import type { LiveErgonomicsAnalysisOutput } from '@/ai/flows/live-ergonomics-analysis-flow';
export const MAX_SESSION_CALLS = 12;
export const ANALYSIS_DELAY_MS = 5000;
export function useLiveAnalysis() {
  const { toast } = useToast();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);
  const cameraGeneration = useRef(0);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const requestingCamera = useRef(false);
  const [isCameraOn, setIsCameraOn] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] =
    useState<LiveErgonomicsAnalysisOutput | null>(null);
  const [workstationId, setWorkstationId] = useState('LIVE-STATION-01');
  const [callCount, setCallCount] = useState(0);
  const stopAnalysis = useCallback(() => {
    generation.current++;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (mounted.current) setIsAnalyzing(false);
  }, []);
  const stopCamera = useCallback(() => {
    cameraGeneration.current++;
    requestingCamera.current = false;
    stopAnalysis();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    if (mounted.current) setIsCameraOn(false);
  }, [stopAnalysis]);
  const startCamera = async () => {
    if (requestingCamera.current || streamRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      toast({
        title: 'Camera unavailable',
        description: 'Use a supported browser over HTTPS or localhost.',
        variant: 'destructive',
      });
      return;
    }
    requestingCamera.current = true;
    const request = ++cameraGeneration.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      if (!mounted.current || request !== cameraGeneration.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      stream
        .getTracks()
        .forEach((track) =>
          track.addEventListener?.('ended', stopCamera, { once: true })
        );
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setIsCameraOn(true);
    } catch {
      if (mounted.current && request === cameraGeneration.current)
        toast({
          title: 'Camera access denied',
          description:
            'Allow camera access in browser settings, then try again.',
          variant: 'destructive',
        });
    } finally {
      if (request === cameraGeneration.current)
        requestingCamera.current = false;
    }
  };
  const startAnalysis = () => {
    if (!streamRef.current || isAnalyzing) return;
    if (!workstationId.trim()) {
      toast({
        title: 'Workstation required',
        description: 'Enter a workstation ID before starting.',
        variant: 'destructive',
      });
      return;
    }
    if (inFlight.current) {
      toast({
        title: 'Analysis finishing',
        description:
          'Wait for the previous request before starting another session.',
      });
      return;
    }
    const current = ++generation.current;
    let calls = 0;
    setCallCount(0);
    setAnalysisResult(null);
    setIsAnalyzing(true);
    const run = async () => {
      if (!mounted.current || current !== generation.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas || !video.videoWidth || !video.videoHeight) {
        stopAnalysis();
        toast({
          title: 'Camera warming up',
          description: 'Wait for the camera picture, then start analysis.',
        });
        return;
      }
      const context = canvas.getContext('2d');
      if (!context) {
        stopAnalysis();
        toast({
          title: 'Snapshot unavailable',
          description: 'This browser cannot capture a camera frame.',
          variant: 'destructive',
        });
        return;
      }
      const scale = Math.min(
        1,
        640 / Math.max(video.videoWidth, video.videoHeight)
      );
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      inFlight.current = true;
      try {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const snapshot = canvas.toDataURL('image/jpeg', 0.7);
        if (snapshot.length > 500000) throw new Error('snapshot too large');
        calls++;
        setCallCount(calls);
        const result = await runLiveErgonomicsAnalysis(
          workstationId.trim(),
          snapshot
        );
        if (!mounted.current || current !== generation.current) return;
        setAnalysisResult(result);
        if (calls >= MAX_SESSION_CALLS) {
          stopAnalysis();
          toast({
            title: 'Session complete',
            description:
              'The 12-request session limit was reached. Review results before starting another session.',
          });
          return;
        }
        timer.current = setTimeout(run, ANALYSIS_DELAY_MS);
      } catch {
        if (mounted.current && current === generation.current) {
          stopAnalysis();
          toast({
            title: 'Analysis failed',
            description:
              'The snapshot could not be analyzed. Check the connection and try again.',
            variant: 'destructive',
          });
        }
      } finally {
        inFlight.current = false;
      }
    };
    void run();
  };
  useEffect(() => {
    mounted.current = true;
    const onVisibility = () => {
      if (document.hidden) stopCamera();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted.current = false;
      stopCamera();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [stopCamera]);
  return {
    videoRef,
    canvasRef,
    isCameraOn,
    hasCameraPermission: isCameraOn,
    isAnalyzing,
    analysisResult,
    workstationId,
    setWorkstationId,
    callCount,
    startCamera,
    stopCamera,
    startAnalysis,
    stopAnalysis,
  };
}
