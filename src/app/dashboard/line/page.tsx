import { LineBalance } from '@/components/dashboard/line-balance';
export default function LinePage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Line Bottleneck Planner</h1>
        <p className="text-muted-foreground">
          Find the station that limits a serial production line and compare its
          capacity with demand. No account or factory connection required.
        </p>
      </div>
      <LineBalance />
    </div>
  );
}
