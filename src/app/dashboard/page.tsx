'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Activity,
  Zap,
  Clock,
  AlertCircle,
  Link2,
} from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import { ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';

const kpiData = [
  { title: 'Uptime', value: '99.8%', icon: Clock, color: 'text-accent' },
  { title: 'HIL Sync Status', value: '<1ms', icon: Link2, color: 'text-green-500' },
  { title: 'Production Rate', value: '1,420 units/hr', icon: Activity, color: 'text-blue-500' },
  { title: 'Active Faults', value: '1', icon: AlertCircle, color: 'text-destructive' },
];

const chartData = [
  { month: 'January', units: 18600 },
  { month: 'February', units: 30500 },
  { month: 'March', units: 23700 },
  { month: 'April', units: 27800 },
  { month: 'May', units: 18900 },
  { month: 'June', units: 23900 },
];

const chartConfig = {
  units: {
    label: 'Units',
    color: 'hsl(var(--primary))',
  },
} satisfies ChartConfig;

const RobotStation = ({ x, label, status }: { x: number; label: string; status: 'ok' | 'warning' | 'error' }) => {
  const statusConfig = {
    ok: { color: 'hsl(var(--accent))', filter: 'drop-shadow(0 0 3px hsl(var(--accent)))' },
    warning: { color: '#f59e0b', filter: 'drop-shadow(0 0 3px #f59e0b)' },
    error: { color: 'hsl(var(--destructive))', filter: 'drop-shadow(0 0 3px hsl(var(--destructive)))' },
  };

  return (
    <g transform={`translate(${x}, 40)`}>
      <path d="M18 8V4.2c0-1.2-1-2.2-2.2-2.2H8.2C7 2 6 3 6 4.2V8" fill="hsl(var(--muted-foreground))" />
      <path d="M6 8h12v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8Z" fill="hsl(var(--muted-foreground))" opacity="0.8" />
      <path d="M12 12v5" stroke="hsl(var(--card))" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="12" cy="9" r="1" fill="hsl(var(--card))" />
      <circle cx={18} cy={-15} r="5" fill={statusConfig[status].color} className="status-indicator" style={{ filter: statusConfig[status].filter }} />
      <text x="12" y="-28" textAnchor="middle" fontSize="12" fill="hsl(var(--foreground))" className="font-semibold">
        {label}
      </text>
    </g>
  );
};


const FactoryLayout = () => (
  <svg viewBox="0 0 700 130" className="w-full h-auto">
    <rect x="0" y="80" width="700" height="40" rx="5" fill="hsl(var(--muted))" />
    <g>
      <path d="M0 100 L 700 100" stroke="hsl(var(--border))" strokeWidth="2" strokeDasharray="10 5" className="animate-[dash_20s_linear_infinite]" />
      <style>{`@keyframes dash { to { stroke-dashoffset: -1000; } }`}</style>
    </g>

    <RobotStation x={100} label="Station 1" status="ok" />
    <RobotStation x={275} label="Station 2" status="ok" />
    <RobotStation x={450} label="Station 3" status="warning" />
    <RobotStation x={625} label="Station 4" status="error" />
  </svg>
);


export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
        <p className="text-muted-foreground">Real-time overview of your factory's digital twin.</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {kpiData.map((kpi) => (
          <Card key={kpi.title}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">{kpi.title}</CardTitle>
              <kpi.icon className={`h-4 w-4 text-muted-foreground ${kpi.color}`} />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{kpi.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-7">
        <Card className="lg:col-span-4">
          <CardHeader>
            <CardTitle>Production Overview</CardTitle>
          </CardHeader>
          <CardContent className="pl-2">
            <ChartContainer config={chartConfig} className="h-[250px] w-full">
              <ResponsiveContainer>
                <BarChart data={chartData} margin={{ top: 5, right: 20, left: -10, bottom: 5 }}>
                  <XAxis dataKey="month" tickLine={false} axisLine={false} tickMargin={8} fontSize={12} />
                  <YAxis tickLine={false} axisLine={false} tickMargin={8} fontSize={12} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="units" fill="var(--color-units)" radius={4} />
                </BarChart>
              </ResponsiveContainer>
            </ChartContainer>
          </CardContent>
        </Card>
        <Card className="lg:col-span-3">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>Live Production Line</CardTitle>
              <div className="flex items-center gap-2">
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-green-500"></span>
                </span>
                <span className="text-sm font-medium text-green-500">LIVE</span>
              </div>
            </div>
          </CardHeader>
          <CardContent className="flex items-center justify-center pt-6">
            <FactoryLayout />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
