// Test helpers for the graph unit tests (imported only by *.test.ts; never by the app).
// The catalogue entries are test doubles shaped like the server's /capabilities tools.

import type { CatalogTool, Spec } from '@/api/types';

const tool = (name: string, flags: Partial<CatalogTool> = {}): CatalogTool => ({
  name,
  title: name.replace(/_/g, ' '),
  description: `${name} (test double)`,
  parameters: {},
  returns: '',
  network: false,
  writes: false,
  requires_approval: false,
  needs_knowledge: false,
  credentials: [],
  restrictions: '',
  ...flags,
});

export const TEST_CATALOG: CatalogTool[] = [
  tool('calculator'),
  tool('web_search', { network: true }),
  tool('send_webhook', { network: true, writes: true, requires_approval: true }),
  tool('knowledge_search', { needs_knowledge: true }),
];

/** research → write → review, two agents, one tool. */
export function testSpec(overrides: Partial<Spec> = {}): Spec {
  return {
    name: 'research-desk',
    version: '1.0',
    template_tier: 'production',
    description: 'Researches and writes',
    framework: 'langgraph',
    artifact_mode: 'code_only',
    instructions: '',
    agents: [
      { id: 'researcher', role: 'Researcher', goal: 'Find facts', backstory: '', tools: ['web_search'], llm_override: null },
      { id: 'writer', role: 'Writer', goal: 'Write clearly', backstory: '', tools: [], llm_override: null },
    ],
    tasks: [
      { id: 'research', description: 'Research the topic', agent_id: 'researcher', expected_output: 'Notes', depends_on: [] },
      { id: 'write', description: 'Write the report', agent_id: 'writer', expected_output: 'Report', depends_on: ['research'] },
      { id: 'review', description: 'Review the report', agent_id: 'writer', expected_output: 'Final report', depends_on: ['write'] },
    ],
    tools: [{ id: 'web_search', template: 'web_search', inputs: {} }],
    permissions: { network: true, external_write: false, require_approval: [] },
    knowledge: { enabled: false, top_k: 4 },
    ...overrides,
  } as Spec;
}
