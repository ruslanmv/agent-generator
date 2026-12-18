# Premium Studio — v0.3.0 experience specification

One product, one React/TypeScript frontend, one platform API.
The premium interface must be usable as an everyday desktop application, not
just a narrow chat page. Retain the current real backend, unified login/guest,
OllaBridge preference and security boundaries. Reuse shared components, API
client, session/prefs providers and the existing desktop/mobile shells.
Do not add another independently maintained HTML/React frontend.

## Information architecture

Proposed desktop workspace (not an implemented screenshot):

```text
Agent Generator | Workspace / Project / Version    Model status   Search   Account
─────────────────────────────────────────────────────────────────────────────────
Create / Generate  | Project: Document Assistant     v3 · reviewed  Run · Export
Projects           | Overview  Pipeline  Test  Knowledge  Tools  Files  Settings
Pipeline           | ┌───────────────────────────────┐ ┌─────────────────────┐
Run                | │ Actual task graph             │ │ Inspector           │
Test Lab           | │ Library → canvas → output    │ │ Role / model / tools │
History            | │                               │ │ Permissions / limits │
Marketplace        | └───────────────────────────────┘ └─────────────────────┘
Export             | Run console / Validation / Contract evidence (resizable)
Runtime / Docker   |
Settings           |
Simple / Developer |
```

- Simple mode: friendly home with prompt, templates and recent owned projects,
  clear next actions; create → review → run → export without navigating a maze.
- Developer mode: full desktop navigation as above, current project persists
  across screens, tabbed inspector, searchable command palette, resizable
  canvas and console, collapsible rail, history and version context.
  Developer mode is a presentation preference, never an authorization bypass.
- Shared user-facing terms: Project/Agent, Draft, Approved version, Run, Test,
  Export, Publish. Display actual capability, readiness, model and version
  context. The project is the existing owned Project/Agent resource, not a
  duplicate persistence model. Show actual IDs/hash in developer mode.
- Login: premium typography, clear administrator and guest actions,
  password visibility, error/working states, mobile keyboard safe. Same React
  entry in HF iframe; private session only top-level when needed, guest no
  account/secret access. Keep the two-secret Space setup.
- Settings: OllaBridge Cloud first, prefilled default base URL,
  Device Pairing instructions/link, code input (hyphen or compact form),
  paired/unpaired/expired/error states, discovered model list, test result,
  revoke/unpair. No actual code in source or logs. Other providers accessible.

## Visual system and interaction

Establish a single design token layer for color, typography, spacing, radii,
borders, shadows, focus and motion. Modern neutral surfaces, subtle cobalt
accent and clear hierarchy. Use consistent 8-point spacing, rounded 10–16px
controls/cards (smaller for dense developer tools), restrained shadows,
typography with readable line heights. Use shared existing logo and icons,
not per-page logos or novelty gradients. Theme light/dark/system; accent and
density settings applied consistently to all surfaces. Avoid full-page
empty space on desktop, clipped content on mobile and oversized modal cards.
Use accessible contrast, visible focus, labels, keyboard navigation, error
summaries, live status and reduced-motion preferences. No hover-only actions.
WCAG 2.2 AA is a target, not a certification claim.

Functional requirements:
- Every page has loading/empty/error/success states with real data, progress
  and safe retry. No sample project or canned run on backend failure.
- Preserve form drafts and selection across back/forward, refresh where safe,
  and mode changes. Scope stored drafts by account; avoid credential storage
  in browser local/session storage. Warn on unsaved changes; support undo
  for draft graph and non-destructive edits.
- Responsive layout at 1440×900, 1280×800, 1024×768, 768px and 390px.
  Desktop inspector becomes drawer on narrow screens; graph has keyboard
  accessible ordered list alternative. No inaccessible hidden advanced
  feature; menu or overflow makes all supported routes reachable.
- Pipeline node/edge changes are validated against the canonical spec;
  approve exact content, persist immutable versions; separate visual layout
  from execution semantics. No unrestricted code editing/execution.
- Generated file preview is real, version-scoped, searchable, copyable,
  downloadable, and distinguish code vs validation/manifest/eval evidence.
- Runtime console shows measured events, tasks, tool calls, approval requests,
  citations, errors and budgets. Redact secrets and avoid exposing private
  reasoning. Test Lab does not cause external writes in dry-run.
- Publish/export use a guided checklist, exact artifact hash, target, impact
  and approval. Show disabled reason when a capability is unavailable.
  Distinguish generated, built, pushed, deployed and verified.

## Acceptance and evidence

Before coding, run the pre-rebuild source locally if feasible (fixtures labeled)
and capture legacy reference screenshots plus route/control inventory. Capture
current baseline from real server, not sample data. Review design proposals for
home, login, simple create, developer wizard, pipeline, run, test, marketplace,
export, runtime, settings; desktop and mobile. Provide interactive implemented
screens, not merely image mockups. Establish shared components and test them.

P0 browser acceptance:
1. From fresh login, choose guest, create and download real validated ZIP;
   return to sign-in without changing frontend. Frame and direct access use
   same bundle; private APIs remain protected; no new HF secret.
2. Admin signs in, pairs OllaBridge with a test double in CI; separately use
   fresh real code for live pairing and model discovery. Create new agent
   with paired model, preserve existing agents' model choice.
3. Create an agent through full developer wizard, choose framework, tools,
   edit graph and permissions, verify review hash equals stored spec/export.
   Test each supported framework and artifact mode; honest export-only state.
4. Run/chat with real queue, upload knowledge, inspect citations and tools,
   test approval deny/allow, cancel/retry/reconnect, compare versions and
   restore. Test Lab assertions use actual outputs and reject unsafe writes.
5. Open every legacy route with/without valid project context; preserve owned
   resources, deny cross-user access. Exercise history, files, templates,
   marketplace, export and runtime workflows, including failure states.
6. Build a disposable container in an isolated trusted builder; publish to
   a test registry/Hub/HF only with test credentials and explicit approval;
   record real remote result. Verify no fake logs or success badges.
7. Settings preference round-trip; keyboard-only navigation, focus,
   dialog dismissal, dark/light, density, contrast, screen-reader labels,
   mobile overflow and desktop resize. Use automated accessibility checks
   plus manual review (automated checks alone do not prove compliance).
8. Actual desktop installers and native menu/tray/deep links/export paths
   on supported OS targets, clean install + upgrade from a backed-up legacy
   project fixture. Check mobile browser and supported native shell.
9. Regression suite: engine, backend, frontend typecheck/lint/build,
   existing e2e/web tests, new desktop/mobile parity tests, HF image smoke,
   auth/isolation, deterministic exports, Matrix/mb and remote MCP. Record
   real results, commit and environment; skipped is not passed.

Proposed UX targets to measure after baseline: no broken primary navigation,
no horizontal overflow at 390px, all advertised enabled actions backed by
real services, first draft review in at most three primary actions after
description, no loss of user data on switching mode, task completion success
on a representative novice/developer usability script. These are goals,
not measured results. Record baseline and comparison; have maintainer review
real screenshots and complete each workflow before release. Keep a visual
regression suite for approved screens at desktop/mobile sizes. Do not claim
enterprise quality purely from visual changes.

## Delivery order

U0 audit and screenshot/route inventory → U1 common design/navigation/access
→ U2 full wizard and project/graph editor → U3 run console/Test Lab/history
→ U4 marketplace/export/runtime and adapters → U5 preferences, native shells,
migration and UX verification. U0–U5 are required release work alongside the
MCP milestones, not optional post-release polish. Implement in focused PRs;
parallelize independent work after common schema/auth decisions. External
integration limitations must be resolved or explicitly accepted by maintainer
before tagging. No rollback to legacy fail-open APIs. 
