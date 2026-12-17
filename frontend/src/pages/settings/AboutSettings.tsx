import { Pill } from '@/components/primitives/Pill';
import { KeyValue, Panel } from '@/components/ui/layout';
import { bytes } from '@/lib/format';
import { info } from '@/lib/platform';
import { useCapabilities } from '@/lib/session';
import { tokens } from '@/styles/tokens';

const DOCS = 'https://github.com/ruslanmv/agent-generator/tree/master/docs';

export function AboutSettings() {
  const c = useCapabilities();
  return (
    <div className="ag-stack" style={{ gap: 20, maxWidth: 760 }}>
      <Panel title="This server">
        <KeyValue
          rows={[
            ['Version', c.version],
            ['Engine', c.engine_version],
            ['Agent runtime', c.runtime_version],
            ['App', `${info.appVersion} (${info.id})`],
            ['Sign-in mode', c.auth_mode],
            ['Running agents', c.execution_enabled ? 'Enabled' : 'Disabled on this server'],
            ['Isolation', c.isolation],
          ]}
        />
      </Panel>
      <Panel title="Frameworks">
        <div className="ag-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {c.frameworks.map((f) => (
            <Pill key={f.id} variant={f.support === 'run' ? 'ok' : 'default'}>
              {f.id} · {f.support === 'run' ? 'runs here' : 'export only'}
            </Pill>
          ))}
        </div>
      </Panel>
      <Panel title="Limits">
        <KeyValue
          rows={[
            ['Agents', String(c.limits.max_agents)],
            ['Runs per day', String(c.limits.max_runs_per_day)],
            ['Runs at the same time', String(c.limits.max_concurrent_runs)],
            ['Run time limit', `${c.limits.run_timeout_seconds} s`],
            ['Upload size', bytes(c.limits.max_upload_bytes)],
            ['Documents per agent', `${c.limits.max_knowledge_files} files, ${bytes(c.limits.max_knowledge_bytes)}`],
          ]}
        />
      </Panel>
      <div className="ag-small">
        <a href={DOCS} target="_blank" rel="noreferrer" style={{ color: tokens.accent }}>Documentation</a> · Agent Generator is open source (Apache-2.0).
      </div>
    </div>
  );
}
