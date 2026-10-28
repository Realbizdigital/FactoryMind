'use client';

import { useLiveAnalysis } from '@/hooks/use-live-analysis';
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
  const {
    videoRef,
    canvasRef,
    isCameraOn,
    hasCameraPermission,
    isAnalyzing,
    analysisResult,
    workstationId,
    setWorkstationId,
    callCount,
    startCamera,
    stopCamera,
    startAnalysis,
    stopAnalysis,
  } = useLiveAnalysis();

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
            Sign in before enabling paid analysis. Camera preview stays on this
            device until you enable analysis. Analysis sends a JPEG snapshot to
            Google AI, with up to 12 requests per session and at least 5 seconds
            between completed requests.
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
            {isCameraOn && (
              <Button variant="outline" onClick={stopCamera}>
                Turn off camera
              </Button>
            )}
            <p role="status" className="text-sm text-muted-foreground">
              Requests this session: {callCount} / 12. Stopping prevents new
              requests; an in-flight request may still complete. Camera and
              analysis stop when this tab is hidden.
            </p>
            <div className="space-y-2">
              <Label htmlFor="workstationId">Workstation ID</Label>
              <Input
                id="workstationId"
                value={workstationId}
                onChange={(e) => setWorkstationId(e.target.value)}
                maxLength={100}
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
