'use client';

import { SaveAnalysis } from './save-analysis';

import { useEffect, useState } from 'react';
import { useFormState, useFormStatus } from 'react-dom';
import { runFaultDetection } from '@/app/actions/factory';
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
import {
  AlertCircle,
  CheckCircle,
  Lightbulb,
  Loader,
  Proportions,
  Wrench,
  Thermometer,
  Gauge,
  Waves,
  Zap,
  Bolt,
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { Badge } from '@/components/ui/badge';
import { Slider } from '../ui/slider';

const initialState = { message: '', errors: {} };

const initialSensorData = {
  temperature_celsius: 85.5,
  pressure_psi: 152.3,
  vibration_hz: 62.1,
  voltage_v: 221.4,
  current_a: 5.8,
};

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full sm:w-auto">
      {pending ? (
        <Loader className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <Proportions className="mr-2 h-4 w-4" />
      )}
      Analyze Data
    </Button>
  );
}

const SensorSlider = ({
  name,
  label,
  icon,
  value,
  onChange,
  min,
  max,
  step,
}: {
  name: string;
  label: string;
  icon: React.ReactNode;
  value: number;
  onChange: (value: number[]) => void;
  min: number;
  max: number;
  step: number;
}) => (
  <div className="space-y-3">
    <div className="flex justify-between items-center">
      <Label htmlFor={name} className="flex items-center gap-2 text-sm">
        {icon} {label}
      </Label>
      <span className="font-mono text-sm bg-muted px-2 py-1 rounded-md">
        {value}
      </span>
    </div>
    <Slider
      id={name}
      name={name}
      defaultValue={[value]}
      onValueChange={onChange}
      min={min}
      max={max}
      step={step}
    />
  </div>
);

export function FaultDetectionForm() {
  const [state, formAction] = useFormState(runFaultDetection, initialState);
  const [sensorData, setSensorData] = useState(initialSensorData);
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

  const handleSliderChange =
    (name: keyof typeof sensorData) => (value: number[]) => {
      setSensorData((prev) => ({ ...prev, [name]: value[0] }));
    };

  const enhancedFormAction = (formData: FormData) => {
    formData.set('sensorData', JSON.stringify(sensorData));
    formAction(formData);
  };

  const ResultCard = ({
    title,
    value,
    icon,
    variant,
  }: {
    title: string;
    value: string | number;
    icon: React.ReactNode;
    variant?:
      'default' | 'destructive' | 'secondary' | 'outline' | null | undefined;
  }) => (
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
          <CardDescription>
            Adjust real-time sensor values to simulate equipment conditions.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={enhancedFormAction} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="equipmentType">Equipment Type</Label>
              <Input
                id="equipmentType"
                name="equipmentType"
                placeholder="e.g., Robotic Arm, CNC Machine"
                defaultValue="Conveyor Belt Motor"
              />
              {state.errors?.equipmentType && (
                <p className="text-sm font-medium text-destructive">
                  {state.errors.equipmentType}
                </p>
              )}
            </div>

            <div className="space-y-6 pt-4">
              <SensorSlider
                name="temperature_celsius"
                label="Temperature (°C)"
                icon={<Thermometer className="h-4 w-4" />}
                value={sensorData.temperature_celsius}
                onChange={handleSliderChange('temperature_celsius')}
                min={20}
                max={150}
                step={0.1}
              />
              <SensorSlider
                name="pressure_psi"
                label="Pressure (PSI)"
                icon={<Gauge className="h-4 w-4" />}
                value={sensorData.pressure_psi}
                onChange={handleSliderChange('pressure_psi')}
                min={50}
                max={250}
                step={0.1}
              />
              <SensorSlider
                name="vibration_hz"
                label="Vibration (Hz)"
                icon={<Waves className="h-4 w-4" />}
                value={sensorData.vibration_hz}
                onChange={handleSliderChange('vibration_hz')}
                min={0}
                max={100}
                step={0.1}
              />
              <SensorSlider
                name="voltage_v"
                label="Voltage (V)"
                icon={<Zap className="h-4 w-4" />}
                value={sensorData.voltage_v}
                onChange={handleSliderChange('voltage_v')}
                min={200}
                max={260}
                step={0.1}
              />
              <SensorSlider
                name="current_a"
                label="Current (A)"
                icon={<Bolt className="h-4 w-4" />}
                value={sensorData.current_a}
                onChange={handleSliderChange('current_a')}
                min={1}
                max={15}
                step={0.1}
              />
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
                kind: 'fault',
                title: 'Fault detection analysis',
                summary: state.data.faultDescription.slice(0, 2000),
                metrics: { confidence: state.data.confidenceLevel * 100 },
              }}
            />
            <Alert
              variant={state.data.faultDetected ? 'destructive' : 'default'}
            >
              {state.data.faultDetected ? (
                <AlertCircle className="h-4 w-4" />
              ) : (
                <CheckCircle className="h-4 w-4" />
              )}
              <CardTitle>
                {state.data.faultDetected
                  ? 'Fault Detected'
                  : 'No Fault Detected'}
              </CardTitle>
              <AlertDescription>{state.data.faultDescription}</AlertDescription>
            </Alert>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <ResultCard
                title="Confidence"
                value={`${(state.data.confidenceLevel * 100).toFixed(0)}%`}
                icon={<Proportions className="h-4 w-4 text-muted-foreground" />}
              />
              <ResultCard
                title="Remaining Useful Life"
                value={state.data.predictedRemainingUsefulLife}
                icon={<Wrench className="h-4 w-4 text-muted-foreground" />}
              />
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Lightbulb className="h-5 w-5 text-yellow-400" />
                  Suggested Actions
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  {state.data.suggestedActions}
                </p>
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
