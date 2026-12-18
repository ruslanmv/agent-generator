// Export center › Hugging Face: prepare a Space for the generated agent. Everything here
// is local (validation, bundle download, commands); publishing from this server is not
// implemented and is shown disabled with the server's reason.

import { useState } from 'react';
import { ship as shipApi } from '@/api/ship';
import type { Agent } from '@/api/types';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { Input } from '@/components/primitives/Input';
import { Pill } from '@/components/primitives/Pill';
import { ErrorState, InlineError, Loading, Notice } from '@/components/ui/feedback';
import { Field, Segmented, Select } from '@/components/ui/forms';
import { CodeBlock, Panel } from '@/components/ui/layout';
import { useCapabilities } from '@/lib/session';
import { HF_LICENSES, hfNameProblems, hfPushCommands, requiredSecretNames } from '@/lib/ship';
import { useAsync } from '@/lib/useAsync';
import { CodeCommands, DownloadResult } from './parts';
import { useVerifiedDownload, type ShipVersion } from './useShip';

export function HuggingFaceWizard({ agent, ship }: { agent: Agent; ship: ShipVersion }) {
  const capabilities = useCapabilities();
  const target = capabilities.publish_targets.find((t) => t.id === 'huggingface');
  const v = ship.detail.data;
  const number = ship.number;
  const formats = useAsync(() => (number ? shipApi.formats(agent.id, number) : Promise.resolve(null)), [agent.id, number]);
  const bundle = formats.data?.find((f) => f.id === 'hf_space') ?? null;
  const download = useVerifiedDownload(agent.id);

  const [namespace, setNamespace] = useState('');
  // null until edited: the Space name starts as the agent's name.
  const [edited, setName] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [license, setLicense] = useState('');

  if (!number) return <Notice>This agent has no saved version.</Notice>;
  if (ship.detail.error) return <ErrorState error={ship.detail.error} onRetry={ship.detail.reload} />;
  if (!v) return <Loading label="Loading version…" />;

  const name = edited ?? v.spec.name;
  const nsProblems = hfNameProblems(namespace, 'namespace');
  const nameProblems = hfNameProblems(name, 'name');
  const valid = nsProblems.length === 0 && nameProblems.length === 0;
  const root = v.spec.name;
  const archive = bundle?.filename ?? `${root}-v${number}-hf-space.zip`;
  const manifest = ship.manifest;
  const required = manifest?.requiredEnv ?? [];
  const optional = manifest?.optionalEnv ?? [];
  const toolSecrets = manifest?.toolSecrets ?? requiredSecretNames(v.spec, capabilities.tools);
  const secretKinds = new Map<string, string>();
  for (const n of required) secretKinds.set(n, 'required');
  for (const n of toolSecrets) if (!secretKinds.has(n)) secretKinds.set(n, 'tool secret');
  for (const n of optional) if (!secretKinds.has(n)) secretKinds.set(n, 'optional');
  const secretRows = [...secretKinds.entries()];

  return (
    <div className="ag-stack" style={{ gap: 20 }}>
      <Notice title={`This prepares a Space for ${root} (version ${number}), the agent you generated`}>
        It does not deploy Agent Generator itself. Nothing is uploaded from here: you create the Space and push the bundle with git.
      </Notice>

      <div className="ag-ship-grid">
        <Panel title="1 · Space settings">
          <div className="ag-stack" style={{ gap: 14 }}>
            <div className="ag-form-grid">
              <Field label="Namespace" htmlFor="hf-namespace" hint="Your user or organisation name." error={namespace ? nsProblems[0] : undefined}>
                <Input id="hf-namespace" value={namespace} onChange={(e) => setNamespace(e.target.value.trim())} placeholder="your-name" autoComplete="off" />
              </Field>
              <Field label="Space name" htmlFor="hf-name" error={nameProblems[0]}>
                <Input id="hf-name" value={name} onChange={(e) => setName(e.target.value.trim())} autoComplete="off" />
              </Field>
            </div>
            <Field label="Visibility" hint="Set when you create the Space. Private Spaces are visible only to you or your organisation.">
              <Segmented
                label="Visibility"
                value={visibility}
                onChange={setVisibility}
                options={[
                  { id: 'private', label: 'Private' },
                  { id: 'public', label: 'Public' },
                ]}
              />
            </Field>
            <Field label="SDK" htmlFor="hf-sdk" hint="The bundle is a Docker Space. The generated project has no Gradio, Streamlit or static web app, so those SDKs are not offered.">
              <Select id="hf-sdk" value="docker" onChange={() => undefined}>
                <option value="docker">Docker</option>
                <option value="gradio" disabled>
                  Gradio (no Gradio app in the project)
                </option>
                <option value="streamlit" disabled>
                  Streamlit (no Streamlit app in the project)
                </option>
                <option value="static" disabled>
                  Static (the project is not a static site)
                </option>
              </Select>
            </Field>
            <Field label="Licence (README front matter)" htmlFor="hf-license">
              <Select id="hf-license" value={license} onChange={(e) => setLicense(e.target.value)}>
                <option value="">None</option>
                {HF_LICENSES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
            {valid && (
              <div className="ag-small">
                Space: <span className="ag-mono">huggingface.co/spaces/{namespace}/{name}</span> · {visibility} · Docker
              </div>
            )}
          </div>
        </Panel>

        <Panel title="2 · Space bundle">
          <div className="ag-stack" style={{ gap: 12 }}>
            {formats.loading && <Loading padded={false} />}
            {formats.error && <ErrorState error={formats.error} onRetry={formats.reload} />}
            {bundle?.available && (
              <>
                <div className="ag-small">
                  The project of version {number} with Space front matter (<span className="ag-mono">sdk: docker</span>, the port its Dockerfile exposes
                  {license ? `, license: ${license}` : ''}) in README.md.
                </div>
                <div>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={download.busy}
                    onClick={() => void download.run({ version: number, format: 'hf_space', expectedHash: v.spec_hash, license: license || undefined })}
                  >
                    <Icon name="download" size={13} /> {download.busy ? 'Preparing…' : `Download ${archive}`}
                  </Button>
                </div>
              </>
            )}
            {bundle && !bundle.available && (
              <>
                <Notice tone="warn" title="This version cannot be packaged as a Space">
                  {bundle.reason}
                </Notice>
                <div className="ag-small">
                  A Docker Space needs a container that serves HTTP. If you add a web server and Dockerfile to the downloaded project yourself, its README.md
                  needs front matter like this (with the port your server listens on):
                </div>
                <CodeBlock>{`---\ntitle: "${root}"\nsdk: docker\napp_port: 7860${license ? `\nlicense: ${license}` : ''}\n---`}</CodeBlock>
              </>
            )}
            <InlineError error={download.error} />
            {download.last && <DownloadResult record={download.last} />}
          </div>
        </Panel>
      </div>

      <div className="ag-ship-grid">
        <Panel title="3 · Secrets the Space needs">
          {secretRows.length === 0 ? (
            <div className="ag-small">This version lists no environment variables. Check its README for model settings.</div>
          ) : (
            <div className="ag-stack" style={{ gap: 10 }}>
              <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }} className="ag-stack">
                {secretRows.map(([secret, kind]) => (
                  <li key={secret} className="ag-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <span className="ag-mono" style={{ fontSize: 13 }}>{secret}</span>
                    <Pill variant={kind === 'required' ? 'warn' : 'default'}>{kind}</Pill>
                  </li>
                ))}
              </ul>
              <div className="ag-small">
                Add each in the Space under Settings › Variables and secrets, as a secret for keys and URLs with credentials. Names only are shown here; the
                values stored for this agent on this server are never copied or sent anywhere.
              </div>
            </div>
          )}
        </Panel>

        <Panel title="4 · Push with git">
          <div className="ag-stack" style={{ gap: 12 }}>
            <div className="ag-small">
              First create the Space at{' '}
              <a href="https://huggingface.co/new-space" target="_blank" rel="noreferrer" className="ag-link">
                huggingface.co/new-space
              </a>{' '}
              (owner {namespace || '…'}, name {name || '…'}, SDK Docker, {visibility}). Then, in the folder where you saved the bundle:
            </div>
            {valid ? (
              <CodeCommands
                title="Commands"
                note="git asks for your Hugging Face user name and an access token with write permission. The token stays on your machine."
              >
                {hfPushCommands({ namespace, name, archive, root, version: number, hash: v.spec_hash })}
              </CodeCommands>
            ) : (
              <div className="ag-small">Enter a valid namespace and Space name to see the commands.</div>
            )}
            {bundle && !bundle.available && <div className="ag-small">These commands assume a bundle that serves HTTP, which this version does not produce (see step 2).</div>}
          </div>
        </Panel>
      </div>

      <Panel title="5 · Publish from Agent Generator">
        <div className="ag-stack" style={{ gap: 12 }}>
          <div className="ag-row" style={{ flexWrap: 'wrap', gap: 10 }}>
            <Button size="sm" variant="primary" disabled title={target?.reason ?? undefined}>
              <Icon name="rocket" size={13} /> Publish to Hugging Face
            </Button>
            <span className="ag-small" style={{ flex: '1 1 320px' }}>{target?.reason}</span>
          </div>
          <ol className="ag-ladder" aria-label="Space status">
            <li data-done={bundle?.available ? 'true' : 'false'}>
              <div className="ag-ladder-name">Generated</div>
              <div className="ag-ladder-state">{bundle?.available ? `Bundle for version ${number}` : 'No Space bundle for this version'}</div>
            </li>
            <li>
              <div className="ag-ladder-name">Uploaded</div>
              <div className="ag-ladder-state">Not by Agent Generator — you push it</div>
            </li>
            <li>
              <div className="ag-ladder-name">Built</div>
              <div className="ag-ladder-state">See the Space's build logs</div>
            </li>
            <li>
              <div className="ag-ladder-name">Running</div>
              <div className="ag-ladder-state">See the Space page</div>
            </li>
            <li>
              <div className="ag-ladder-name">Verified</div>
              <div className="ag-ladder-state">Not checked by Agent Generator</div>
            </li>
          </ol>
        </div>
      </Panel>
    </div>
  );
}
