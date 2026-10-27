'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Activity, Zap, Clock, AlertCircle, Link2 } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import {
  ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';

const kpiData = [
  { title: 'Uptime', value: '99.8%', icon: Clock, color: 'text-accent' },
  {
    title: 'HIL Sync Status',
    value: '<1ms',
    icon: Link2,
    color: 'text-green-500',
  },
  {
    title: 'Production Rate',
    value: '1,420 units/hr',
    icon: Activity,
    color: 'text-blue-500',
  },
  {
    title: 'Active Faults',
    value: '1',
    icon: AlertCircle,
    color: 'text-destructive',
  },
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

const FactoryLayout = () => {
  const RobotStation = ({
    label,
    status,
    style,
  }: {
    label: string;
    status: 'ok' | 'warning' | 'error';
    style: React.CSSProperties;
  }) => {
    const statusConfig = {
      ok: {
        color: 'hsl(var(--accent))',
        filter: 'drop-shadow(0 0 3px hsl(var(--accent)))',
      },
      warning: { color: '#f59e0b', filter: 'drop-shadow(0 0 3px #f59e0b)' },
      error: {
        color: 'hsl(var(--destructive))',
        filter: 'drop-shadow(0 0 3px hsl(var(--destructive)))',
      },
    };

    return (
      <div className="absolute w-24 h-32" style={style}>
        {/* Base */}
        <div className="absolute bottom-0 w-full h-4 bg-muted-foreground/50 rounded-t-sm" />
        {/* Body */}
        <div className="absolute bottom-4 w-20 h-20 bg-muted-foreground/80 left-1/2 -translate-x-1/2 rounded-sm" />
        {/* Arm */}
        <div className="absolute bottom-12 left-1/2 -translate-x-1/2 w-4 h-10 bg-muted-foreground origin-bottom animate-robot-arm">
          <div className="w-full h-2 bg-card/80" />
        </div>
        {/* Status Light */}
        <div
          className="absolute top-0 left-1/2 -translate-x-1/2 w-3 h-3 rounded-full status-indicator"
          style={{
            backgroundColor: statusConfig[status].color,
            filter: statusConfig[status].filter,
          }}
        />
        <div className="absolute -top-5 left-1/2 -translate-x-1/2 text-xs font-semibold text-foreground">
          {label}
        </div>
      </div>
    );
  };

  return (
    <div className="w-full h-[300px] flex items-center justify-center p-4">
      <div className="relative w-full h-full" style={{ perspective: '800px' }}>
        {/* Conveyor Belt */}
        <div
          className="absolute w-full h-24 bg-muted-foreground/20 top-1/2 -translate-y-1/2"
          style={{ transform: 'rotateX(60deg)' }}
        >
          <div className="absolute top-0 left-0 w-full h-full bg-[linear-gradient(to_right,hsl(var(--border))_1px,transparent_1px)] bg-[size:20px_100%] animate-conveyor" />
        </div>

        {/* Robots */}
        <div
          className="absolute w-full h-full"
          style={{ transform: 'rotateX(60deg) translateY(-20px)' }}
        >
          <RobotStation
            label="Station 1"
            status="ok"
            style={{ left: '10%', bottom: '65%' }}
          />
          <RobotStation
            label="Station 2"
            status="ok"
            style={{ left: '35%', bottom: '65%' }}
          />
          <RobotStation
            label="Station 3"
            status="warning"
            style={{ left: '60%', bottom: '65%' }}
          />
          <RobotStation
            label="Station 4"
            status="error"
            style={{ left: '85%', bottom: '65%' }}
          />
        </div>
      </div>
      <style>{`
                @keyframes conveyor {
                    to { background-position-x: -20px; }
                }
                .animate-conveyor { animation: conveyor 0.5s linear infinite; }

                @keyframes robot-arm {
                    0%, 100% { transform: rotate(0deg); }
                    25% { transform: rotate(20deg); }
                    75% { transform: rotate(-20deg); }
                }
                .animate-robot-arm { animation: robot-arm 4s ease-in-out infinite; }
            `}</style>
    </div>
  );
};

export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
        <p className="text-muted-foreground">
          Real-time overview of your factory&apos;s digital twin.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {kpiData.map((kpi) => (
          <Card key={kpi.title}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">{kpi.title}</CardTitle>
              <kpi.icon
                className={`h-4 w-4 text-muted-foreground ${kpi.color}`}
              />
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
            <ChartContainer config={chartConfig} className="h-[300px] w-full">
              <ResponsiveContainer>
                <BarChart
                  data={chartData}
                  margin={{ top: 5, right: 20, left: -10, bottom: 5 }}
                >
                  <XAxis
                    dataKey="month"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    fontSize={12}
                  />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    fontSize={12}
                  />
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
          <CardContent className="flex items-center justify-center">
            <FactoryLayout />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
