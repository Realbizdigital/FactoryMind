'use client';

import { useState, useRef, useEffect } from 'react';
import { useToast } from '@/hooks/use-toast';
import { runLiveErgonomicsAnalysis } from '@/app/actions/factory';
import type { LiveErgonomicsAnalysisOutput } from '@/ai/flows/live-ergonomics-analysis-flow';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Camera,
  CameraOff,
  CheckCircle,
  XCircle,
  Loader,
  Activity,
} from 'lucide-react';
import { Switch } from '../ui/switch';

export function LiveErgonomicsAnalysis() {
  const { toast } = useToast();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const analysisIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const [hasCameraPermission, setHasCameraPermission] = useState(false);
  const [isCameraOn, setIsCameraOn] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] =
    useState<LiveErgonomicsAnalysisOutput | null>(null);
  const [workstationId, setWorkstationId] = useState('LIVE-STATION-01');

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      setHasCameraPermission(true);
      setIsCameraOn(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch (error) {
      console.error('Error accessing camera:', error);
      setHasCameraPermission(false);
      setIsCameraOn(false);
      toast({
        variant: 'destructive',
        title: 'Camera Access Denied',
        description:
          'Please enable camera permissions in your browser settings.',
      });
    }
  };

  const stopCamera = () => {
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
    }
    setIsCameraOn(false);
    stopAnalysis();
  };

  const captureFrame = (): string | null => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (context) {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg');
      }
    }
    return null;
  };

  const performAnalysis = async () => {
    const imageDataUri = captureFrame();
    if (!imageDataUri) return;

    try {
      const result = await runLiveErgonomicsAnalysis(
        workstationId,
        imageDataUri
      );
      setAnalysisResult(result);
    } catch (error: any) {
      console.error(error);
      toast({
        variant: 'destructive',
        title: 'Analysis Failed',
        description: error.message || 'Could not get analysis from the AI.',
      });
      stopAnalysis(); // Stop on error
    }
  };

  const startAnalysis = () => {
    if (analysisIntervalRef.current) return;
    setIsAnalyzing(true);
    setAnalysisResult(null);
    performAnalysis(); // Perform one immediately
    analysisIntervalRef.current = setInterval(performAnalysis, 5000); // Analyze every 5 seconds
  };

  const stopAnalysis = () => {
    if (analysisIntervalRef.current) {
      clearInterval(analysisIntervalRef.current);
      analysisIntervalRef.current = null;
    }
    setIsAnalyzing(false);
  };

  useEffect(() => {
    startCamera();
    return () => {
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            Live Camera Feed
            {isCameraOn && (
              <Badge
                variant={isAnalyzing ? 'destructive' : 'secondary'}
                className="flex items-center gap-2"
              >
                {isAnalyzing ? (
                  <>
                    <Loader className="h-3 w-3 animate-spin" />
                    ANALYZING
                  </>
                ) : (
                  <>
                    <Camera className="h-3 w-3" />
                    LIVE
                  </>
                )}
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            The AI is monitoring this feed for ergonomic analysis.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="aspect-video w-full rounded-md bg-muted flex items-center justify-center">
            <video
              ref={videoRef}
              className="h-full w-full rounded-md object-cover"
              autoPlay
              muted
              playsInline
            />
            {!hasCameraPermission && (
              <div className="text-center text-muted-foreground p-4">
                <CameraOff className="mx-auto h-12 w-12" />
                <p className="mt-2">Camera permission is required.</p>
                <Button onClick={startCamera} className="mt-4">
                  Enable Camera
                </Button>
              </div>
            )}
          </div>
          <div className="mt-4 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="workstationId">Workstation ID</Label>
              <Input
                id="workstationId"
                value={workstationId}
                onChange={(e) => setWorkstationId(e.target.value)}
                disabled={isAnalyzing}
              />
            </div>
            <div className="flex items-center space-x-2">
              <Switch
                id="analysis-toggle"
                checked={isAnalyzing}
                onCheckedChange={(checked) =>
                  checked ? startAnalysis() : stopAnalysis()
                }
                disabled={!isCameraOn}
              />
              <Label htmlFor="analysis-toggle">Enable Real-Time Analysis</Label>
            </div>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Real-Time Analysis</CardTitle>
          <CardDescription>
            Live feedback on operator posture and ergonomic risk.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!isAnalyzing && !analysisResult && (
            <div className="flex min-h-[300px] items-center justify-center rounded-md border border-dashed text-center text-muted-foreground">
              <p>Start analysis to see live results here.</p>
            </div>
          )}

          {isAnalyzing && !analysisResult && (
            <div className="flex min-h-[300px] items-center justify-center rounded-md border border-dashed text-center text-muted-foreground">
              <div className="flex flex-col items-center gap-2">
                <Loader className="h-8 w-8 animate-spin" />
                <p>Performing initial analysis...</p>
              </div>
            </div>
          )}

          {analysisResult && (
            <div className="space-y-4">
              <Alert
                variant={analysisResult.isOptimal ? 'default' : 'destructive'}
              >
                {analysisResult.isOptimal ? (
                  <CheckCircle className="h-4 w-4" />
                ) : (
                  <XCircle className="h-4 w-4" />
                )}
                <AlertTitle>
                  {analysisResult.isOptimal
                    ? 'Optimal Posture Detected'
                    : 'Ergonomic Risk Detected'}
                </AlertTitle>
                <AlertDescription>
                  {analysisResult.postureDescription}
                </AlertDescription>
              </Alert>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Activity className="h-4 w-4 text-muted-foreground" />
                    Immediate Risks
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {analysisResult.immediateRisks.length > 0 ? (
                    <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
                      {analysisResult.immediateRisks.map((risk, index) => (
                        <li key={index}>{risk}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No immediate risks identified in the current posture.
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </CardContent>
      </Card>
      <canvas ref={canvasRef} className="hidden"></canvas>
    </div>
  );
}
