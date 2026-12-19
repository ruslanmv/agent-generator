# Product refinement: simpler by default, nothing removed

This change makes the web app easier for a first-time user without taking anything away
from an experienced one. Everyday tasks come first, and the advanced tools stay one click
away. Every route, feature, setting and API contract from before still works. No backend
code changed.

It follows the mobile and navigation design in PR #23 and builds on the premium mobile work
in PR #24.

## What changed

| Area | Before | Now |
|---|---|---|
| Navigation | Sidebar grouped as Build, Operate, Ship | **New agent, My agents, Templates, History**, then **Advanced tools** (Run, Pipeline, Test Lab, Export, Runtime) as a group you open or close (remembered), then Settings |
| Modes | Simple / Developer | **Simple / Advanced**. Simple keeps the advanced tools one click away; Advanced shows every tool up front, plus the technical details Developer mode showed |
| Create | "Draft my agent", 4 examples, planner only in Developer mode | **Create agent**, 5 editable examples, a **Describe → Review → Use** indicator, the planner under **Advanced options** in both modes, and **Approve and create** on the review |
| Agent workspace | 9 tabs and 4 action buttons on every agent | Simple: **Chat, Knowledge, Configure, Code** plus **More**, with **Run** and **Download code**. Advanced: every tab and tool |
| Opening an agent | Always the overview | **Chat** if it can run now, **Code** if it only exports, otherwise the overview, which says what to set up. `/projects/<id>` is still the overview |
| Code ownership | File browser | **Your agent's code**: what the download contains, how to run it locally, how to change it, and a Download code button |
| Errors | Server message, with the code or the request id | A plain explanation and a link to the fix. **Technical details** keeps the message, code, HTTP status and request id |
| Empty states | Varied | The wording from the brief, each with its action |
| Onboarding | None | An optional **Getting started** checklist on My agents, ticked from the account's real state, hideable (remembered) |

## Navigation

```
New agent        /create
My agents        /projects
Templates        /marketplace     (Templates, Tools, MatrixHub, MCP servers)
History          /history
Advanced tools ▸ Run /run · Pipeline /pipeline · Test Lab /test · Export /export · Runtime /runtime
Settings         /settings
```

- **One registry.** The sidebar, the phone drawer and the collapsed icon rail all read
  `NAV_PRIMARY`, `NAV_ADVANCED` and `NAV_FOOTER` in `frontend/src/lib/navigation.ts`. A unit
  test checks that each destination appears exactly once.
- **The advanced group remembers its state.** Until the user opens or closes it, it follows
  the mode: open in Advanced, closed in Simple. After that it stays as the user left it
  (`ag.nav_advanced_open`).
- **You never lose your place.** When the group is closed, the advanced page you are on
  still shows in the list.
- **Unchanged:**
  - addresses and old-address redirects
  - <kbd>G</kbd> shortcuts and the command palette
  - project context and roles

## Simple and Advanced mode

- **Where to switch:** the sidebar foot, the phone drawer, Settings → General, the command
  palette, or <kbd>Ctrl</kbd> <kbd>.</kbd>.
- **What is stored:** the same `developer` preference as before, per device, with the
  account default for new devices. Existing choices carry over.
- **What switching changes:** presentation only. It never changes a setting, an agent or a
  permission. It keeps the address and unsaved text; the check below confirms this.
- **What Simple mode does:** keeps tabs and tools under **More** or **Advanced tools**. It
  hides nothing for good, and nothing it keeps aside is out of reach.

## Terminology

These are label changes only. Identifiers, routes, API fields and stored values did not
change. Where the old word helps, the tooltip keeps it.

| Before | Now |
|---|---|
| Projects | My agents ("Your agents (projects)…") |
| Create / Draft my agent | New agent / Create agent; the review step's button is "Approve and create" |
| Marketplace (navigation) | Templates. The page is "Templates and tools", under the "Marketplace" eyebrow |
| Settings → Models | Settings → AI models; the palette entry is "AI model settings" |
| Agent tabs: Settings / Files / Activity | Configure / Code / History |
| Export (agent action, Simple mode) | Download code |
| Developer mode | Advanced mode |
| Select a project, Choose a project… | Select an agent, Choose an agent… |

"Execute" and "Knowledge ingestion" did not appear in the interface. Knowledge already says
"Upload documents".

## Feature preservation matrix

How each row was verified:

- **e2e:** `e2e/web` golden path, against the real backend and a scripted test-double model.
- **modes:** `refine_check` (both modes, 9 widths, light and dark, plus functional checks; see Test results).
- **nav:** `scripts/dev/mobile_nav_check.py`.
- **unit:** vitest.
- **untouched:** the files were not modified by this change.

| Existing feature | Current location | New location | Verified |
|---|---|---|---|
| Create (describe, model chip, Ctrl+Enter, no-model note) | Sidebar Build → Create | Sidebar **New agent**; same page | e2e, modes |
| Create examples | 4 examples | 5 examples (Data analyst uses the CSV table tools) | modes |
| Planner choice | Developer mode, or a non-default planner | **Advanced options** in both modes | modes |
| Guided wizard (framework, agents & tasks, tools & memory, safety & limits, review) | Create → Customize step by step | Unchanged | e2e (guided creation) |
| Approval before saving | Review → Create agent | Review → **Approve and create** | e2e |
| Account defaults in new agents | Create → Review | Unchanged | e2e |
| Projects list (search, status, framework, sort, grid/list, duplicate, delete) | Sidebar Build → Projects | Sidebar **My agents**; same page | e2e, modes |
| Pipeline | Sidebar Build | Advanced tools; agent **More** (Simple) or header (Advanced) | nav, e2e (pipeline) |
| Run console | Sidebar Operate; agent header | Advanced tools; agent header **Run** (both modes) | nav, e2e (opens from Test Lab) |
| Test Lab | Sidebar Operate; agent header | Advanced tools; agent **More** (Simple) or header (Advanced) | e2e (test lab), nav |
| History | Sidebar Operate | Sidebar (primary) | e2e |
| Marketplace (templates, tools, MatrixHub, MCP) | Sidebar Ship → Marketplace | Sidebar **Templates**; all four tabs kept | e2e, modes |
| Export (ZIP, VS Code, Colab, Space, API endpoint, Hugging Face, watsonx, all targets) | Sidebar Ship; agent header | Advanced tools; agent **Download code** (Simple) or **Export** (Advanced); Code tab | nav, untouched |
| Runtime (container build context) | Sidebar Ship | Advanced tools; agent **More** (Simple) or header (Advanced); phone agent menu | nav |
| Settings: models, general, defaults, templates, shortcuts, data, account, about, audit | Sidebar foot | Unchanged ("Models" tab reads "AI models") | e2e, untouched |
| Old addresses (`/agents`, `/activity`, `/templates`, `/generate`, `/docker`) | Redirects | Unchanged | e2e, unit |
| Shortcuts (Mod+K, Mod+B, Mod+., ?, G + key) | Global | Unchanged; descriptions follow the labels | e2e (palette), unit |
| Command palette (destinations, agents, actions, settings) | Mod+K | Unchanged; group "My agents" | e2e |
| Agent picker (top bar) | "Select a project" | "Select an agent" | modes |
| Mode switch | Sidebar, drawer, General, palette, Mod+. | Same places, labelled Advanced | modes |
| Collapsed icon rail | All destinations | All destinations, with a separator before the advanced ones | modes |
| Phone drawer (focus trap, Escape, swipe, recent agents, search, appearance) | Drawer | Unchanged; Advanced tools group with a 44 px toggle | nav, mobile_touch |
| Agent overview (readiness, what it does, next steps, permissions, version evidence) | Tab, `/projects/<id>` | Same address; tab in Advanced, **More → Overview** in Simple | modes |
| Chat (threads, drafts, streaming, Stop, approvals, citations, Details) | Tab | Tab (both modes); the default landing for runnable agents | e2e, nav (with a real model reply) |
| Knowledge (upload, test search, limits) | Tab | Tab (both modes) | e2e |
| Tools and secrets | Tab | Tab in Advanced; **More → Tools** in Simple | modes |
| Workflow (spec JSON editor in Advanced) | Tab | Tab in Advanced; **More → Workflow** in Simple | modes |
| Generated files (tree, search, copy, download, versions) | Tab "Files" | Tab **Code**, with "Your agent's code" | modes |
| Versions (view, compare, restore) | Tab | Tab in Advanced; **More → Versions** in Simple | modes (deep link) |
| Agent runs | Tab "Activity" | Tab **History** (More in Simple) | e2e |
| Agent settings (name, model, publishing, delete) | Tab "Settings" | Tab **Configure** | modes |
| Setup notice with Fix links | Workspace | Unchanged | modes |
| Phone agent menu (tabs, actions, conversations) | Top-bar title | Unchanged; adds Runtime; shows "Download code" in Simple | nav, modes |
| Technical details (spec JSON, ids, hashes, traces, tokens) | Developer mode | Advanced mode; the same gates | unit (pipeline render), untouched |
| Error details (code, request id) | Shown inline, varying by screen | Under **Technical details** on every screen | unit, modes (real model error) |
| Sign-in (Hugging Face, GitHub, email) | Sign-in page | Unchanged | hf_signin_check |
| Frameworks (LangGraph runs here; CrewAI, CrewAI Flow, ReAct, watsonx export) | Create, Defaults, filters | Unchanged; export-only agents open on Code | modes (CrewAI agent) |
| Providers (OllaBridge local/cloud, API key, local, managed) | Settings → Models | Unchanged | untouched |
| API and backend | — | No change: no backend file is modified | git diff |

## Test results

All run on 2026-12-19 against the real local platform, with Ollama models for real
replies.

| Check | Result |
|---|---|
| `test.sh frontend` (tsc -b, vitest, vite build) and eslint (0 warnings) | pass; 166/166 unit tests (156 before; new tests cover workspace tabs, landing, sections, errors and onboarding) |
| e2e golden path (desktop and phone profiles) | 17 passed, 1 skipped. The skip is the existing desktop-only keyboard test on the phone profile |
| Both modes × 320, 360, 375, 390, 412, 430, 768, 1024, 1440 × light and dark (8 screens each), plus functional checks | 788/788. Covers: no sideways scrolling, theme applied, no JS errors, tabs and actions per mode, phone agent menu, sidebar and drawer memory, More menu, Escape and focus, deep links, Back/Forward, mode switch keeps the address, agent settings and unsaved text, examples, stages, landing links, export-only agent, a real model error with technical details, onboarding |
| `mobile_nav_check.py --send` | 56/56, including a real reply from a local model |
| `mobile_touch.py` | all pass |
| `desktop_check.py` | pass |
| `mobile_audit.py` (264 screens) | No sideways scrolling, no covered controls, no zoom-triggering fields, no JS errors. Small-target spacing warnings fell from 35 to 19; all are in components this change does not touch |
| `mobile_perf.py` (throttled phone, FCP / LCP) | My agents 1.04 / 1.62 s, chat 1.00 / 2.10 s, pipeline 1.00 / 2.12 s. Before: 1.01 / 1.80, 0.97 / 2.06, 0.98 / 2.09 |
| `hf_signin_check.py` | 29/29 |
| Backend | not run for this branch: no backend file changed |

The onboarding checklist's unfinished state was checked with a **test double**: one
intercepted request answered with an empty run list. The real local account has already
done every step, and with the real data the checklist correctly stays hidden.

## Screenshots

Before and after, desktop (1440 px, light):

![Before and after on a desktop](assets/screenshots/refinement/desktop-before-after.png)

Before and after on a phone (390 px):

![Before and after on a phone](assets/screenshots/refinement/mobile-before-after.png)

Simple and Advanced mode on the same agent:

![Simple and Advanced mode](assets/screenshots/refinement/modes.png)

States: the More menu, the code panel, an export-only agent, a real model error with
technical details, no model chosen, and the getting-started checklist (test double):

![States](assets/screenshots/refinement/states.png)

Dark theme:

![Dark theme](assets/screenshots/refinement/dark.png)

## Limitations

- **Emulated devices only.** Phones and tablets were tested with Playwright emulation
  (Chromium), not on real iOS or Android devices.
- **Old tour screenshots.** The tour screenshots in the frontend guide and the README
  still show the previous labels. Regenerate them with `scripts/dev/screenshots.py`.
- **Wording pass is not complete.** Deeper pages (Pipeline, Run, Export, Runtime, Test Lab)
  still say "project" in places, for example "The project changed".
- **No public templates preview.** A read-only preview for signed-out visitors needs
  anonymous access to the templates API, which is a backend change. It is left for a
  follow-up.
- **Onboarding is in one place.** The checklist shows on My agents only. A first-time user
  lands on New agent (the start page setting is unchanged) and sees it after creating
  their first agent.
- **Old audit findings remain.** The 19 small-target spacing warnings and the 11–11.5 px
  pill text predate this change.

## Recommendations

1. Regenerate the tour screenshots and README images once this lands.
2. Finish the wording pass in the deeper pages, so "agent" is used everywhere for the
   object called "project" today.
3. Add a public, read-only templates gallery for signed-out visitors (needs backend work).
4. Consider making Simple mode's **More** sections searchable from the command palette by
   agent, for example "Versions of <agent>".
5. Fix the old small-target spacing findings: the tool checkboxes, the project bar title
   and the template card titles.
