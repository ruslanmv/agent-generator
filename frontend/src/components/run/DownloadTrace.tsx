// "Download trace": the run and its full event list as JSON, exactly as the API serves them.
//
// Nothing is added or rewritten here. Credentials never reach run records or events (the
// worker receives the provider key on stdin and tools read secrets from their environment),
// so the served data is what is saved.

import { operate } from '@/api/operate';
import { Icon } from '@/components/icons/Icon';
import { Button } from '@/components/primitives/Button';
import { InlineError } from '@/components/ui/feedback';
import { useToast } from '@/components/ui/Toast';
import { fs, isWeb } from '@/lib/platform';
import { traceDocument, traceFilename } from '@/lib/trace';
import { useAction } from '@/lib/useAsync';

export function DownloadTraceButton({ runId, label = 'Download trace' }: { runId: string; label?: string }) {
  const toast = useToast();
  const save = useAction(async () => {
    const trace = await operate.trace(runId);
    const text = traceDocument(trace.run, trace.events);
    const where = await fs.saveFile(traceFilename(trace.run), new TextEncoder().encode(text), 'application/json');
    if (where) toast(`Trace saved to ${where}`);
    else if (isWeb()) toast('Trace downloaded');
  });
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => void save.run()} disabled={save.busy}>
        <Icon name="download" size={12} /> {save.busy ? 'Preparing…' : label}
      </Button>
      {save.error && <InlineError error={save.error} />}
    </>
  );
}
