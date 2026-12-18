// Names for the API's types. `schema.ts` is generated from the backend's OpenAPI document
// (`npm run gen:api`) — never edit it by hand.

import type { components } from './schema';

type S = components['schemas'];

export type Session = S['SessionOut'];
export type User = S['UserOut'];
export type TokenPair = S['TokenPair'];

export type Capabilities = S['CapabilitiesOut'];
export type CatalogTool = S['ToolOut'];
export type PublishTarget = S['PublishTargetOut'];
export type Template = S['TemplateOut'];
export type TemplateDetail = S['TemplateDetailOut'];
export type Usage = S['UsageSummaryOut'];

export type Providers = S['ProvidersOut'];
export type Connection = S['ConnectionOut'];
export type ConnectionInput = S['ConnectionIn'];
export type ConnectionPatch = S['ConnectionPatch'];
export type Diagnostics = S['DiagnosticsOut'];
export type DiagnosticCheck = S['CheckOut'];
export type PairingStatus = S['PairingStatusOut'];
export type PairResult = S['PairOut'];
export type LocalGateway = S['GatewayOut'];
export type LocalGatewayInput = S['LocalIn'];

export type Spec = S['ProjectSpec'];
export type SpecAgent = S['AgentSpec'];
export type SpecTask = S['TaskSpec'];
export type SpecTool = S['ToolSpec'];
export type PlanInput = S['PlanIn'];
export type Plan = S['PlanOut'];
export type AgentCreate = S['AgentCreateIn'];
export type AgentPatch = S['AgentPatchIn'];
export type AgentSummary = S['AgentOut'];
export type Agent = S['AgentDetailOut'];
export type Version = S['VersionOut'];
export type VersionDetail = S['VersionDetailOut'];
export type ProjectFile = S['FileOut'];
export type FileContent = S['FileContentOut'];
export type Publish = S['PublishOut'];

export type Knowledge = S['KnowledgeOut'];
export type KnowledgeFile = S['KnowledgeFileOut'];
export type Passage = S['PassageOut'];
export type Secrets = S['SecretsOut'];

export type Run = S['RunOut'];
export type RunStatus = Run['status'];
export type RunEvent = S['EventOut'];
export type RunEvents = S['EventsOut'];
export type Citation = S['CitationOut'];
export type Approval = S['ApprovalOut'];
export type Conversation = S['ConversationOut'];
export type ConversationDetail = S['ConversationDetailOut'];

export type MarketplaceAgent = S['MarketplaceAgent'];

export const TERMINAL_STATUSES: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled', 'timed_out'];

export function isTerminal(status: RunStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}
