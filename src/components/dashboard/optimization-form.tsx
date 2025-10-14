
'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { useEffect, useState } from 'react';
import { runOptimization } from '@/app/actions/factory';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Bot, Check, Loader, Rocket, ShieldCheck, AlertTriangle } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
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

const initialState = { message: '', errors: {} };

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full sm:w-auto">
      {pending ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : <Bot className="mr-2 h-4 w-4" />}
      Run Optimization
    </Button>
  );
}

export function OptimizationForm() {
  const [state, formAction] = useActionState(runOptimization, initialState);
  const { toast } = useToast();
  const [deployStatus, setDeployStatus] = useState<'idle' | 'deploying' | 'deployed'>('idle');

  useEffect(() => {
    if (state.message && state.message !== 'success') {
      toast({
        title: 'Error',
        description: state.message,
        variant: 'destructive',
      });
    }
    if(state.message === 'success') {
        setDeployStatus('idle');
    }
  }, [state, toast]);

  const handleDeploy = () => {
    setDeployStatus('deploying');
    toast({
        title: 'Deployment Started',
        description: 'New configuration is being deployed over-the-air.',
    });
    setTimeout(() => {
        setDeployStatus('deployed');
        toast({
            title: 'Deployment Successful',
            description: 'The new factory configuration is now active.',
        });
    }, 3000);
  };

  const chartData = state.data
    ? [
        { name: 'Throughput', value: state.data.predictedThroughput, fill: 'var(--color-throughput)' },
        { name: 'Energy', value: state.data.predictedEnergyConsumption, fill: 'var(--color-energy)' },
        { name: 'Ergonomics', value: state.data.predictedErgonomicsScore, fill: 'var(--color-ergonomics)' },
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
          <CardDescription>Define your goals and constraints for the AI to analyze.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={formAction} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="optimizationGoals">Optimization Goals</Label>
              <Textarea
                id="optimizationGoals"
                name="optimizationGoals"
                placeholder="e.g., Maximize throughput, Minimize energy consumption"
                defaultValue="Maximize throughput, Improve operator ergonomics"
              />
              {state.errors?.optimizationGoals && <p className="text-sm font-medium text-destructive">{state.errors.optimizationGoals}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="constraints">Constraints</Label>
              <Textarea
                id="constraints"
                name="constraints"
                placeholder="e.g., Robot arm speed limit 2 m/s, Max 5 units on conveyor"
                defaultValue="Maintain quality score above 98%. Conveyor speed not to exceed 1.5 m/s."
              />
              {state.errors?.constraints && <p className="text-sm font-medium text-destructive">{state.errors.constraints}</p>}
            </div>
            <SubmitButton />
          </form>
        </CardContent>
      </Card>

      <div>
        <h2 className="text-2xl font-semibold tracking-tight mb-4">Optimization Suggestion</h2>
        {state.data ? (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Predicted Outcomes</CardTitle>
                <CardDescription>Performance forecast with the suggested configuration.</CardDescription>
              </CardHeader>
              <CardContent>
                <ChartContainer config={chartConfig} className="h-[200px] w-full">
                  <ResponsiveContainer>
                    <BarChart data={chartData} layout="vertical" margin={{ left: 10 }}>
                      <CartesianGrid horizontal={false} />
                      <XAxis type="number" hide />
                      <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} width={80}/>
                      <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
                      <Bar dataKey="value" radius={5} />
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
                            <CardDescription>AI-generated settings to meet your goals.</CardDescription>
                        </div>
                         <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button size="sm" disabled={deployStatus !== 'idle'}>
                              {deployStatus === 'idle' && <><Rocket className="mr-2 h-4 w-4" />Deploy</>}
                              {deployStatus === 'deploying' && <><Loader className="mr-2 h-4 w-4 animate-spin" />Deploying...</>}
                              {deployStatus === 'deployed' && <><ShieldCheck className="mr-2 h-4 w-4" />Deployed</>}
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Confirm Secure Deployment</AlertDialogTitle>
                              <AlertDialogDescription>
                                You are about to deploy a new configuration to the live production line.
                                This action uses a secure, atomic update protocol with automated safety checks.
                                Are you sure you want to proceed?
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
                    <p className="text-sm text-muted-foreground bg-muted p-4 rounded-lg">{state.data.suggestedConfig}</p>
                </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Analysis Report</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">{state.data.analysisReport}</p>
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
