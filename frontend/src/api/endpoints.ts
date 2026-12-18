// One function per API call, typed from the generated schema.

import { download, request } from './client';
import type {
  Agent,
  AgentCreate,
  AgentPatch,
  AgentSummary,
  Capabilities,
  Connection,
  ConnectionInput,
  ConnectionPatch,
  Conversation,
  ConversationDetail,
  Diagnostics,
  FileContent,
  Knowledge,
  KnowledgeFile,
  LocalGateway,
  LocalGatewayInput,
  MarketplaceAgent,
  PairingStatus,
  PairResult,
  Passage,
  Plan,
  PlanInput,
  ProjectFile,
  Providers,
  Publish,
  Run,
  RunEvents,
  RunStatus,
  Secrets,
  Session,
  Template,
  TemplateDetail,
  TokenPair,
  Usage,
  User,
  Version,
  VersionDetail,
} from './types';

const v1 = '/api/v1';
const enc = encodeURIComponent;

export const auth = {
  session: () => request<Session>(`${v1}/auth/session`, { noRefresh: true }),
  login: (email: string, password: string) =>
    request<TokenPair>(`${v1}/auth/login`, { body: { email, password }, noRefresh: true }),
  register: (email: string, password: string, name?: string) =>
    request<TokenPair>(`${v1}/auth/register`, { body: { email, password, name: name || null }, noRefresh: true }),
  logout: () => request<unknown>(`${v1}/auth/logout`, { method: 'POST', noRefresh: true }),
  logoutAll: () => request<unknown>(`${v1}/auth/logout-all`, { method: 'POST' }),
  me: () => request<User>(`${v1}/auth/me`),
  githubLoginUrl: (next: string) => `${v1}/auth/github/login?next=${enc(next)}`,
  huggingfaceLoginUrl: (next: string) => `${v1}/auth/huggingface/login?next=${enc(next)}`,
};

export const platform = {
  capabilities: () => request<Capabilities>(`${v1}/capabilities`),
  templates: () => request<Template[]>(`${v1}/templates`),
  template: (id: string) => request<TemplateDetail>(`${v1}/templates/${enc(id)}`),
  usage: () => request<Usage>(`${v1}/usage`),
  deleteAccount: () => request<void>(`${v1}/account`, { method: 'DELETE', query: { confirm: 'delete' } }),
  marketplace: (q?: string) => request<MarketplaceAgent[]>(`${v1}/marketplace/agents`, { query: { q } }),
};

export const providers = {
  list: () => request<Providers>(`${v1}/providers`),
  create: (body: ConnectionInput) => request<Connection>(`${v1}/providers`, { body }),
  update: (id: string, body: ConnectionPatch) =>
    request<Connection>(`${v1}/providers/${enc(id)}`, { method: 'PATCH', body }),
  remove: (id: string) => request<void>(`${v1}/providers/${enc(id)}`, { method: 'DELETE' }),
  models: (id: string) => request<{ models: string[] }>(`${v1}/providers/${enc(id)}/models`),
  test: (body: { connection_id?: string; base_url?: string; api_key?: string; model?: string }) =>
    request<Diagnostics>(`${v1}/providers/test`, { body }),
};

export const ollabridge = {
  status: () => request<PairingStatus>(`${v1}/ollabridge/status`),
  pair: (code: string, serverUrl?: string, agentId?: string) =>
    request<PairResult>(`${v1}/ollabridge/pair`, {
      body: { code, server_url: serverUrl || null, agent_id: agentId || null },
    }),
  unpair: (connectionId: string) =>
    request<PairingStatus>(`${v1}/ollabridge/unpair`, { body: { connection_id: connectionId } }),
  /** A self-hosted gateway (default: this computer) and what connecting to it needs. */
  checkLocal: (serverUrl: string) => request<LocalGateway>(`${v1}/ollabridge/local`, { query: { server_url: serverUrl } }),
  connectLocal: (body: Partial<LocalGatewayInput>) => request<PairResult>(`${v1}/ollabridge/local`, { body }),
};

export const agents = {
  plan: (body: PlanInput) => request<Plan>(`${v1}/agents/plan`, { body }),
  list: (q?: string) => request<AgentSummary[]>(`${v1}/agents`, { query: { q, limit: 200 } }),
  get: (id: string) => request<Agent>(`${v1}/agents/${enc(id)}`),
  create: (body: AgentCreate) => request<Agent>(`${v1}/agents`, { body }),
  update: (id: string, body: AgentPatch) => request<Agent>(`${v1}/agents/${enc(id)}`, { method: 'PATCH', body }),
  remove: (id: string) => request<void>(`${v1}/agents/${enc(id)}`, { method: 'DELETE' }),
  duplicate: (id: string) => request<Agent>(`${v1}/agents/${enc(id)}/duplicate`, { method: 'POST' }),
  versions: (id: string) => request<Version[]>(`${v1}/agents/${enc(id)}/versions`),
  version: (id: string, n: number) => request<VersionDetail>(`${v1}/agents/${enc(id)}/versions/${n}`),
  restore: (id: string, n: number) =>
    request<Agent>(`${v1}/agents/${enc(id)}/versions/${n}/restore`, { method: 'POST' }),
  files: (id: string, version?: number) =>
    request<ProjectFile[]>(`${v1}/agents/${enc(id)}/files`, { query: { version } }),
  file: (id: string, path: string, version?: number) =>
    request<FileContent>(`${v1}/agents/${enc(id)}/files/content`, { query: { path, version } }),
  export: (id: string, opts: { version?: number; includeKnowledge?: boolean } = {}) =>
    download(`${v1}/agents/${enc(id)}/export`, {
      version: opts.version,
      include_knowledge: opts.includeKnowledge ? 'true' : undefined,
    }),
  publishStatus: (id: string) => request<Publish>(`${v1}/agents/${enc(id)}/publish`),
  publish: (id: string) => request<Publish>(`${v1}/agents/${enc(id)}/publish`, { method: 'POST' }),
  unpublish: (id: string) => request<Publish>(`${v1}/agents/${enc(id)}/publish`, { method: 'DELETE' }),
};

export const knowledge = {
  list: (agentId: string) => request<Knowledge>(`${v1}/agents/${enc(agentId)}/knowledge`),
  upload: (agentId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<KnowledgeFile>(`${v1}/agents/${enc(agentId)}/knowledge`, { body: form });
  },
  remove: (agentId: string, fileId: string) =>
    request<void>(`${v1}/agents/${enc(agentId)}/knowledge/${enc(fileId)}`, { method: 'DELETE' }),
  search: (agentId: string, query: string) =>
    request<Passage[]>(`${v1}/agents/${enc(agentId)}/knowledge/search`, { body: { query } }),
};

export const secrets = {
  list: (agentId: string) => request<Secrets>(`${v1}/agents/${enc(agentId)}/secrets`),
  set: (agentId: string, key: string, value: string) =>
    request<unknown>(`${v1}/agents/${enc(agentId)}/secrets/${enc(key)}`, { method: 'PUT', body: { value } }),
  remove: (agentId: string, key: string) =>
    request<void>(`${v1}/agents/${enc(agentId)}/secrets/${enc(key)}`, { method: 'DELETE' }),
};

export const runs = {
  start: (agentId: string, input: string) => request<Run>(`${v1}/agents/${enc(agentId)}/runs`, { body: { input } }),
  chat: (agentId: string, message: string, conversationId?: string | null) =>
    request<Run>(`${v1}/agents/${enc(agentId)}/chat`, {
      body: { message, conversation_id: conversationId ?? null },
    }),
  conversations: (agentId: string) => request<Conversation[]>(`${v1}/agents/${enc(agentId)}/conversations`),
  conversation: (agentId: string, conversationId: string) =>
    request<ConversationDetail>(`${v1}/agents/${enc(agentId)}/conversations/${enc(conversationId)}`),
  list: (opts: { agentId?: string; status?: RunStatus; active?: boolean; limit?: number; offset?: number } = {}) =>
    request<Run[]>(`${v1}/runs`, {
      query: {
        agent_id: opts.agentId,
        status: opts.status,
        active: opts.active ? 'true' : undefined,
        limit: opts.limit ?? 50,
        offset: opts.offset,
      },
    }),
  get: (id: string) => request<Run>(`${v1}/runs/${enc(id)}`),
  events: (id: string, after = 0) => request<RunEvents>(`${v1}/runs/${enc(id)}/events`, { query: { after, limit: 1000 } }),
  cancel: (id: string) => request<Run>(`${v1}/runs/${enc(id)}/cancel`, { method: 'POST' }),
  retry: (id: string) => request<Run>(`${v1}/runs/${enc(id)}/retry`, { method: 'POST' }),
  decide: (id: string, approvalId: string, approved: boolean, reason?: string) =>
    request<Run>(`${v1}/runs/${enc(id)}/approvals/${enc(approvalId)}`, {
      body: { approved, reason: reason || null },
    }),
  streamPath: (id: string) => `${v1}/runs/${enc(id)}/events/stream`,
};
