'use client';

import { SaveAnalysis } from './save-analysis';

import { useEffect, useRef, useState } from 'react';
import { useFormState, useFormStatus } from 'react-dom';
import { runErgonomicsAnalysis } from '@/app/actions/factory';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import {
  CheckCircle,
  FileVideo,
  Loader,
  UserCheck,
  Zap,
  Lightbulb,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import { Progress } from '../ui/progress';

const initialState = { message: '', errors: {} };

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full sm:w-auto">
      {pending ? (
        <Loader className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <UserCheck className="mr-2 h-4 w-4" />
      )}
      Analyze Ergonomics
    </Button>
  );
}

const RiskCard = ({
  risk,
}: {
  risk: {
    type: string;
    description: string;
    severity: string;
    timestamp: string;
  };
}) => {
  const severityMap = {
    Low: {
      variant: 'secondary',
      icon: <CheckCircle className="h-4 w-4 text-green-500" />,
    },
    Medium: {
      variant: 'outline',
      icon: <AlertTriangle className="h-4 w-4 text-yellow-500" />,
    },
    High: { variant: 'destructive', icon: <XCircle className="h-4 w-4" /> },
  } as const;

  const currentSeverity = risk.severity as keyof typeof severityMap;

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            {severityMap[currentSeverity].icon}
            {risk.type}
          </CardTitle>
          <Badge variant={severityMap[currentSeverity].variant}>
            {risk.severity}
          </Badge>
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground mb-2">{risk.description}</p>
        <p className="text-xs font-mono bg-muted/50 rounded px-2 py-1 w-fit">
          Timestamp: {risk.timestamp}
        </p>
      </CardContent>
    </Card>
  );
};

export function ErgonomicsAnalysisForm() {
  const [state, formAction] = useFormState(runErgonomicsAnalysis, initialState);
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');

  useEffect(() => {
    if (state.message && state.message !== 'success') {
      toast({
        title: 'Error',
        description: state.message,
        variant: 'destructive',
      });
    }
    if (state.message === 'success' && fileInputRef.current) {
      fileInputRef.current.value = '';
      setFileName('');
    }
  }, [state, toast]);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      setFileName(file.name);
    } else {
      setFileName('');
    }
  };

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Analysis Input</CardTitle>
          <CardDescription>
            Upload an MP4, WebM, or QuickTime video up to 500 KB for ergonomic
            analysis.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={formAction} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="workstationId">Workstation ID</Label>
              <Input
                id="workstationId"
                name="workstationId"
                placeholder="e.g., WS-007, ASSEMBLY-A3"
                defaultValue="PACKAGING-B1"
              />
              {state.errors?.workstationId && (
                <p className="text-sm font-medium text-destructive">
                  {state.errors.workstationId}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="videoFile">Workstation Video</Label>
              <Input
                id="videoFile"
                name="videoFile"
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                ref={fileInputRef}
                onChange={handleFileChange}
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileVideo className="mr-2 h-4 w-4" />
                {fileName ? 'Change video' : 'Select video'}
              </Button>
              {fileName && (
                <p className="text-sm text-muted-foreground mt-2">
                  Selected: {fileName}
                </p>
              )}
              {state.errors?.videoFile && (
                <p className="text-sm font-medium text-destructive">
                  {state.errors.videoFile}
                </p>
              )}
            </div>
            <SubmitButton />
          </form>
        </CardContent>
      </Card>

      <div>
        <h2 className="text-2xl font-semibold tracking-tight mb-4">
          Analysis Result
        </h2>
        {state.data ? (
          <div className="space-y-4">
            <SaveAnalysis
              draft={{
                kind: 'ergonomics',
                title: 'Workstation ergonomics',
                summary: state.data.suggestions.join('; ').slice(0, 2000),
                metrics: { ergonomics: state.data.ergonomicScore },
              }}
            />
            <Card>
              <CardHeader>
                <CardTitle>
                  Ergonomic Score: {state.data.ergonomicScore}/100
                </CardTitle>
                <CardDescription>
                  Overall assessment of ergonomic safety.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Progress value={state.data.ergonomicScore} />
              </CardContent>
            </Card>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                  <CardTitle className="text-sm font-medium">
                    Fatigue Level
                  </CardTitle>
                  <Zap className="h-4 w-4 text-muted-foreground" />
                </CardHeader>
                <CardContent>
                  <div className="text-2xl font-bold">
                    <Badge
                      variant={
                        state.data.fatigueLevel.toLowerCase() === 'high' ||
                        state.data.fatigueLevel.toLowerCase() === 'very high'
                          ? 'destructive'
                          : 'secondary'
                      }
                    >
                      {state.data.fatigueLevel}
                    </Badge>
                  </div>
                </CardContent>
              </Card>
            </div>

            <div>
              <h3 className="text-xl font-semibold tracking-tight my-4">
                Identified Risks
              </h3>
              {state.data.riskFactors.length > 0 ? (
                <div className="space-y-4">
                  {state.data.riskFactors.map((risk, index) => (
                    <RiskCard key={index} risk={risk} />
                  ))}
                </div>
              ) : (
                <Alert>
                  <CheckCircle className="h-4 w-4" />
                  <AlertTitle>No Major Risks Identified</AlertTitle>
                  <AlertDescription>
                    The observed activities fall within safe ergonomic
                    parameters.
                  </AlertDescription>
                </Alert>
              )}
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Lightbulb className="h-5 w-5 text-yellow-400" />
                  Improvement Suggestions
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="list-disc pl-5 space-y-2 text-sm text-muted-foreground">
                  {state.data.suggestions.map((suggestion, index) => (
                    <li key={index}>{suggestion}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        ) : (
          <Card className="flex items-center justify-center min-h-[400px]">
            <div className="text-center text-muted-foreground">
              <p>Ergonomic analysis results will be displayed here.</p>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
