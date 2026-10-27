import { FaultDetectionForm } from '@/components/dashboard/fault-detection-form';

export default function FaultDetectionPage() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">
          Fault Detection & Prediction
        </h1>
        <p className="text-muted-foreground">
          Analyze real-time sensor data to detect faults and predict
          equipment&apos;s remaining useful life.
        </p>
      </div>
      <FaultDetectionForm />
    </div>
  );
}
