'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { useEffect } from 'react';
import { runFaultDetection } from '@/app/actions/factory';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertCircle, CheckCircle, Lightbulb, Loader, Proportions, Wrench } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { Badge } from '@/components/ui/badge';

const initialState = { message: '', errors: {} };

const defaultSensorData = JSON.stringify(
  {
    temperature_celsius: 85.5,
    pressure_psi: 152.3,
    vibration_hz: 62.1,
    voltage_v: 221.4,
    current_a: 5.8,
  },
  null,
  2
);

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full sm:w-auto">
      {pending ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : <Proportions className="mr-2 h-4 w-4" />}
      Analyze Data
    </Button>
  );
}

export function FaultDetectionForm() {
  const [state, formAction] = useActionState(runFaultDetection, initialState);
  const { toast } = useToast();

  useEffect(() => {
    if (state.message && state.message !== 'success') {
      toast({
        title: 'Error',
        description: state.message,
        variant: 'destructive',
      });
    }
  }, [state, toast]);

  const ResultCard = ({ title, value, icon, variant }: { title: string, value: string | number, icon: React.ReactNode, variant?: 'default' | 'destructive' | 'secondary' | 'outline' | null | undefined }) => (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        {icon}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">
            {variant ? <Badge variant={variant}>{value}</Badge> : value}
        </div>
      </CardContent>
    </Card>
  );

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Input Parameters</CardTitle>
          <CardDescription>Provide equipment details and sensor data for analysis.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={formAction} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="equipmentType">Equipment Type</Label>
              <Input
                id="equipmentType"
                name="equipmentType"
                placeholder="e.g., Robotic Arm, CNC Machine"
                defaultValue="Conveyor Belt Motor"
              />
              {state.errors?.equipmentType && <p className="text-sm font-medium text-destructive">{state.errors.equipmentType}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="sensorData">Sensor Data (JSON)</Label>
              <Textarea
                id="sensorData"
                name="sensorData"
                className="font-mono min-h-[200px]"
                defaultValue={defaultSensorData}
              />
              {state.errors?.sensorData && <p className="text-sm font-medium text-destructive">{state.errors.sensorData}</p>}
            </div>
            <SubmitButton />
          </form>
        </CardContent>
      </Card>

      <div>
        <h2 className="text-2xl font-semibold tracking-tight mb-4">Analysis Result</h2>
        {state.data ? (
          <div className="space-y-4">
            <Alert variant={state.data.faultDetected ? 'destructive' : 'default'}>
              {state.data.faultDetected ? <AlertCircle className="h-4 w-4" /> : <CheckCircle className="h-4 w-4" />}
              <AlertTitle>{state.data.faultDetected ? 'Fault Detected' : 'No Fault Detected'}</AlertTitle>
              <AlertDescription>{state.data.faultDescription}</AlertDescription>
            </Alert>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
               <ResultCard title="Confidence" value={`${(state.data.confidenceLevel * 100).toFixed(0)}%`} icon={<Proportions className="h-4 w-4 text-muted-foreground" />} />
               <ResultCard title="Remaining Useful Life" value={state.data.predictedRemainingUsefulLife} icon={<Wrench className="h-4 w-4 text-muted-foreground" />} />
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Lightbulb className="h-5 w-5 text-yellow-400" />
                  Suggested Actions
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">{state.data.suggestedActions}</p>
              </CardContent>
            </Card>
          </div>
        ) : (
          <Card className="flex items-center justify-center min-h-[400px]">
            <div className="text-center text-muted-foreground">
              <p>Results will be displayed here after analysis.</p>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
