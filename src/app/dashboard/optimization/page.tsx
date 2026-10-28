import { OptimizationForm } from '@/components/dashboard/optimization-form';

export default function OptimizationPage() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">
          AI-Driven Optimization
        </h1>
        <p className="text-muted-foreground">
          Run &quot;what-if&quot; scenarios to optimize for throughput, energy,
          and ergonomics.
        </p>
      </div>
      <OptimizationForm />
    </div>
  );
}
