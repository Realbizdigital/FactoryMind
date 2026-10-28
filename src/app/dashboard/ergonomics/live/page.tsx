import { LiveErgonomicsAnalysis } from '@/components/dashboard/live-ergonomics-analysis';

export default function LiveErgonomicsPage() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">
          Live Ergonomics Monitoring
        </h1>
        <p className="text-muted-foreground">
          Real-time ergonomic analysis using your webcam. Position yourself as
          you would at a workstation.
        </p>
      </div>
      <LiveErgonomicsAnalysis />
    </div>
  );
}
