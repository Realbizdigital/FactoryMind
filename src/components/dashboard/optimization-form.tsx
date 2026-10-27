'use client';

import { SaveAnalysis } from './save-analysis';

import { useEffect, useState } from 'react';
import { useFormState, useFormStatus } from 'react-dom';
import { runOptimization } from '@/app/actions/factory';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Bot,
  Check,
  Loader,
  Rocket,
  ShieldCheck,
  TrendingUp,
  Zap,
  UserCheck as UserCheckIcon,
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Legend,
} from 'recharts';
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Checkbox } from '../ui/checkbox';

const initialState = { message: '', errors: {} };

const optimizationGoals = [
  {
    id: 'throughput',
    label: 'Maximize Throughput',
    icon: <TrendingUp className="h-5 w-5 text-blue-500" />,
  },
  {
    id: 'energy',
    label: 'Minimize Energy Consumption',
    icon: <Zap className="h-5 w-5 text-yellow-500" />,
  },
  {
    id: 'ergonomics',
    label: 'Improve Operator Ergonomics',
    icon: <UserCheckIcon className="h-5 w-5 text-green-500" />,
  },
];

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full sm:w-auto">
      {pending ? (
        <Loader className="mr-2 h-4 w-4 animate-spin" />
      ) : (
        <Bot className="mr-2 h-4 w-4" />
      )}
      Run Optimization
    </Button>
  );
}

export function OptimizationForm() {
  const [state, formAction] = useFormState(runOptimization, initialState);
  const { toast } = useToast();
  const [deployStatus, setDeployStatus] = useState<
    'idle' | 'deploying' | 'deployed'
  >('idle');

  useEffect(() => {
    if (state.message && state.message !== 'success') {
      toast({
        title: 'Error',
        description: state.message,
        variant: 'destructive',
      });
    }
    if (state.message === 'success') {
      setDeployStatus('idle');
    }
  }, [state, toast]);

  const handleDeploy = () => {
    setDeployStatus('deploying');
    toast({
      title: 'Deployment Started',
      description:
        'Simulating configuration deployment; no hardware is connected.',
    });
    setTimeout(() => {
      setDeployStatus('deployed');
      toast({
        title: 'Deployment Successful',
        description:
          'Deployment simulation completed. No hardware settings were changed.',
      });
    }, 3000);
  };

  const chartData = state.data
    ? [
        {
          name: 'Predicted',
          throughput: state.data.predictedThroughput,
          energy: state.data.predictedEnergyConsumption,
          ergonomics: state.data.predictedErgonomicsScore,
        },
        {
          name: 'Simulated baseline',
          throughput: Math.round(state.data.predictedThroughput * 0.8),
          energy: Math.round(state.data.predictedEnergyConsumption * 1.2),
          ergonomics: Math.round(state.data.predictedErgonomicsScore * 0.9),
        },
      ]
    : [];

  const chartConfig = {
    throughput: { label: 'Throughput', color: 'hsl(var(--chart-1))' },
    energy: { label: 'Energy (kWh)', color: 'hsl(var(--chart-2))' },
    ergonomics: { label: 'Ergonomics Score', color: 'hsl(var(--chart-3))' },
  } satisfies ChartConfig;

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Optimization Scenario</CardTitle>
          <CardDescription>
            Define your goals and constraints for the AI to analyze.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={formAction} className="space-y-6">
            <div className="space-y-4">
              <Label>Optimization Goals</Label>
              <div className="space-y-2">
                {optimizationGoals.map((goal) => (
                  <div
                    key={goal.id}
                    className="flex items-center space-x-3 rounded-md border p-3"
                  >
                    <Checkbox
                      id={goal.id}
                      name="optimizationGoals"
                      value={goal.label}
                      defaultChecked={['throughput', 'ergonomics'].includes(
                        goal.id
                      )}
                    />
                    <Label
                      htmlFor={goal.id}
                      className="flex items-center gap-2 font-normal"
                    >
                      {goal.icon}
                      {goal.label}
                    </Label>
                  </div>
                ))}
              </div>
              {state.errors?.optimizationGoals && (
                <p className="text-sm font-medium text-destructive">
                  {state.errors.optimizationGoals}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="constraints">Constraints</Label>
              <Textarea
                id="constraints"
                name="constraints"
                placeholder="e.g., Robot arm speed limit 2 m/s, Max 5 units on conveyor"
                defaultValue="Maintain quality score above 98%. Conveyor speed not to exceed 1.5 m/s."
              />
              {state.errors?.constraints && (
                <p className="text-sm font-medium text-destructive">
                  {state.errors.constraints}
                </p>
              )}
            </div>
            <SubmitButton />
          </form>
        </CardContent>
      </Card>

      <div>
        <h2 className="text-2xl font-semibold tracking-tight mb-4">
          Optimization Suggestion
        </h2>
        {state.data ? (
          <div className="space-y-4">
            <SaveAnalysis
              draft={{
                kind: 'optimization',
                title: 'Optimization scenario',
                summary: state.data.analysisReport.slice(0, 2000),
                metrics: {
                  throughput: state.data.predictedThroughput,
                  energy: state.data.predictedEnergyConsumption,
                  ergonomics: state.data.predictedErgonomicsScore,
                },
              }}
            />
            <Card>
              <CardHeader>
                <CardTitle>Predicted vs. Simulated Baseline</CardTitle>
                <CardDescription>
                  Illustrative comparison. The baseline is derived from
                  predictions, not measured factory data.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ChartContainer
                  config={chartConfig}
                  className="h-[250px] w-full"
                >
                  <ResponsiveContainer>
                    <BarChart data={chartData}>
                      <CartesianGrid vertical={false} />
                      <XAxis
                        dataKey="name"
                        tickLine={false}
                        tickMargin={10}
                        axisLine={false}
                      />
                      <YAxis />
                      <ChartTooltip content={<ChartTooltipContent />} />
                      <Legend />
                      <Bar
                        dataKey="throughput"
                        fill="var(--color-throughput)"
                        radius={4}
                      />
                      <Bar
                        dataKey="energy"
                        fill="var(--color-energy)"
                        radius={4}
                      />
                      <Bar
                        dataKey="ergonomics"
                        fill="var(--color-ergonomics)"
                        radius={4}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </ChartContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex justify-between items-start">
                  <div>
                    <CardTitle>Suggested Configuration</CardTitle>
                    <CardDescription>
                      AI-generated settings to meet your goals.
                    </CardDescription>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button size="sm" disabled={deployStatus !== 'idle'}>
                        {deployStatus === 'idle' && (
                          <>
                            <Rocket className="mr-2 h-4 w-4" />
                            Deploy
                          </>
                        )}
                        {deployStatus === 'deploying' && (
                          <>
                            <Loader className="mr-2 h-4 w-4 animate-spin" />
                            Deploying...
                          </>
                        )}
                        {deployStatus === 'deployed' && (
                          <>
                            <ShieldCheck className="mr-2 h-4 w-4" />
                            Deployed
                          </>
                        )}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <CardTitle>Confirm Simulated Deployment</CardTitle>
                        <AlertDialogDescription>
                          This demo simulates deployment of the suggested
                          configuration. No production hardware is connected and
                          no safety protocol is executed. Are you sure you want
                          to proceed?
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={handleDeploy}>
                          <ShieldCheck className="mr-2 h-4 w-4" />
                          Confirm & Deploy
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground bg-muted p-4 rounded-lg">
                  {state.data.suggestedConfig}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Analysis Report</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">
                  {state.data.analysisReport}
                </p>
              </CardContent>
            </Card>
          </div>
        ) : (
          <Card className="flex items-center justify-center min-h-[400px]">
            <div className="text-center text-muted-foreground">
              <p>Results will be displayed here after optimization.</p>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
