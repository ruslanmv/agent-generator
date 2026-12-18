// Pipeline workspace for one project: the interactive graph editor (UX-08).
//
// The graph is derived from the project's current version. Edits change a draft; saving
// sends the draft to the server, which validates it and stores it as a new immutable version.

import { ProjectScope } from '@/components/shell/ProjectScope';
import { PipelineEditor } from './PipelineEditor';
import './pipeline.css';

export function PipelinePage() {
  return (
    <ProjectScope section="pipeline" fullBleed>
      {({ agent, setAgent }) => <PipelineEditor agent={agent} setAgent={setAgent} />}
    </ProjectScope>
  );
}
