// Optional getting-started checklist on My agents. Each step is ticked from what the server
// reports (model connections, agents, runs); it disappears once everything is done, and the
// reader can hide it at any time (remembered; Settings → General shows it again).

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { providers, runs } from '@/api/endpoints';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { InlineError } from '@/components/ui/feedback';
import { onboardingHidden, onboardingSteps, setOnboardingHidden } from '@/lib/onboarding';
import { useProjects } from '@/lib/project-context';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/useAsync';

export function GettingStarted() {
  const { user } = useSession();
  const userId = user?.id;
  const [hidden, setHidden] = useState(() => onboardingHidden(userId));
  useEffect(() => setHidden(onboardingHidden(userId)), [userId]);
  const { projects } = useProjects();
  const state = useAsync(
    () => (hidden ? Promise.resolve(null) : Promise.all([providers.list(), runs.list({ limit: 1 })])),
    [hidden],
  );

  if (hidden || !userId || !projects) return null;
  if (state.error) {
    return (
      <section className="ag-onboarding" aria-labelledby="ag-onboarding-title">
        <h2 id="ag-onboarding-title" className="ag-h4">Getting started</h2>
        <InlineError error={state.error} />
      </section>
    );
  }
  if (!state.data) return null;

  const [providerList, runList] = state.data;
  const steps = onboardingSteps({ connections: providerList.connections.length, agents: projects, hasRun: runList.length > 0 });
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return null;
  const next = steps.find((s) => !s.done);

  const hide = () => {
    setOnboardingHidden(userId, true);
    setHidden(true);
  };

  return (
    <section className="ag-onboarding" aria-labelledby="ag-onboarding-title">
      <div className="ag-onboarding-head">
        <div>
          <h2 id="ag-onboarding-title" className="ag-h4" style={{ margin: 0 }}>Getting started</h2>
          <div className="ag-small">
            {done} of {steps.length} done. Optional: hide it whenever you like.
          </div>
        </div>
        <Button size="sm" variant="quiet" onClick={hide} aria-label="Hide the getting-started checklist">
          Hide
        </Button>
      </div>
      <ol className="ag-onboarding-steps">
        {steps.map((s) => (
          <li key={s.id} data-done={s.done || undefined}>
            <span className="ag-onboarding-mark" aria-hidden="true">
              {s.done ? <Icon name="check" size={11} /> : null}
            </span>
            <div className="ag-grow" style={{ minWidth: 0 }}>
              <div className="ag-onboarding-title">
                {s.title}
                <span className="ag-sr-only">{s.done ? ' (done)' : ' (to do)'}</span>
              </div>
              <div className="ag-small">{s.detail}</div>
            </div>
            {!s.done && (
              <Link to={s.action.to} className={`ag-btn ag-btn-sm ${s === next ? 'ag-btn-primary' : 'ag-btn-ghost'}`}>
                {s.action.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
