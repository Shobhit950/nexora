import { useState } from 'react';
import ExecutionAnalytics from '../components/dashboard/ExecutionAnalytics';
import type { ExecutionRange } from '../components/dashboard/executionData';
import { useDemo } from '../demo/DemoProvider';
import { demoAnalytics } from '../demo/demoData';
import './executionHistory.css';

export function DemoAnalyticsPage() {
  const demo = useDemo()!;
  const [range, setRange] = useState<ExecutionRange>('7d');
  return <div className="history-page">
    <header className="history-heading">
      <div><h1>Analytics</h1><p>{demo.workflows.length} workflows. Metrics include sample runs and your simulations.</p></div>
    </header>
    <ExecutionAnalytics range={range} analytics={demoAnalytics(demo.runs, range)} error={false} onRetry={() => {}} onRangeChange={setRange} />
  </div>;
}
