import { platform } from '@/api/endpoints';
import { ErrorState, Loading } from '@/components/ui/feedback';
import { Panel } from '@/components/ui/layout';
import { useAsync } from '@/lib/useAsync';
import { tokens } from '@/styles/tokens';

export function UsageSettings() {
  const usage = useAsync(() => platform.usage(), []);
  if (usage.loading) return <Loading />;
  if (usage.error || !usage.data) return <ErrorState error={usage.error} onRetry={usage.reload} />;
  const u = usage.data;
  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 760 }}>
      <Panel title="Limits">
        <Meter label="Agents" used={u.agents.used} limit={u.agents.limit} />
        <Meter label="Runs today" used={u.runs_today.used} limit={u.runs_today.limit} />
        <Meter label="Runs at the same time" used={u.active_runs.used} limit={u.active_runs.limit} />
      </Panel>
      <Panel title="Last 30 days">
        <div className="ag-row" style={{ gap: 40, flexWrap: 'wrap' }}>
          <Stat label="Runs" value={u.runs_30d} />
          <Stat label="Tokens" value={u.tokens_30d} />
        </div>
        <div className="ag-small" style={{ marginTop: 10 }}>
          Tokens are counted from what each model reports. Runs whose model did not report usage are counted from an estimate.
        </div>
      </Panel>
    </div>
  );
}

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const share = limit > 0 ? Math.min(1, used / limit) : 0;
  return (
    <div style={{ marginBottom: 14 }}>
      <div className="ag-row" style={{ justifyContent: 'space-between', fontSize: 13 }}>
        <span>{label}</span>
        <span className="ag-num">{used} of {limit}</span>
      </div>
      <div style={{ height: 6, background: tokens.surface2, marginTop: 6 }} role="meter" aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit} aria-label={label}>
        <div style={{ height: '100%', width: `${share * 100}%`, background: share >= 0.9 ? tokens.err : tokens.accent }} />
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="ag-cap">{label}</div>
      <div className="ag-num" style={{ fontSize: 28, fontWeight: 300, marginTop: 4 }}>{value.toLocaleString()}</div>
    </div>
  );
}
