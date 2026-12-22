# Mobile sign-in and workspace navigation

Design proposal · [Current phone layout](assets/screenshots/mobile-chat.png) · [Web app guide](frontend-guide.md)

A first-time visitor should know how to enter the workspace, describe a job and review the draft. A returning user should be able to resume an agent from any screen without losing a message.

![Three proposed phone layouts showing the Space welcome page, left navigation drawer and focused chat](assets/mobile-entry-concept.svg)

These are concept screens. Use the existing brand mark and real workspace data in the app. The plus in the chat header starts a new conversation. The drawer's **New agent** starts a separate creation flow.

## 1. Make sign-in feel like one clear decision

Start in [SignIn.tsx](../frontend/src/pages/SignIn.tsx) and the shared AccessLayout. Keep the existing session checks, provider URLs, error handling and redirect rules. Scope visual changes so other access screens remain usable.

Use one centered column with a 400 px maximum width, 20 px side padding (16 at 320 px) and generous vertical space. Place the existing mark above a single **Agent Generator** heading. Replace the repeated welcome heading, description and footer slogan with one line of copy that can wrap naturally.

> Build AI agents. Own your code. Run anywhere.

On phones remove the raised outer card. On wide screens use a subtle surface boundary. Use the existing dark provider button, a clear secondary email action and a quiet GitHub source link. Keep the source link visually distinct from GitHub authentication. Avoid a second navigation header before sign-in.

| Context | What the visitor sees | Behavior to preserve |
| --- | --- | --- |
| Embedded Space with Hugging Face | **Continue with Hugging Face ↗**, then **Sign in with email ↗**. Show “Sign-in opens in a new tab.” once. | Open provider login or the standalone app respectively. Keep the new-tab protections. Never render a credential form inside the frame. |
| Embedded without that provider | **Open Agent Generator ↗** | Open the standalone entry point. |
| Direct with Hugging Face | Primary provider button, then **Sign in with email** | Reveal the form in place and focus Email. Preserve the requested return path. Omit external arrows and new-tab copy. |
| Email only | **Sign in** heading, Email, Password, **Sign in** button | Show the form immediately. Keep password-manager support and an accessible Show/Hide control. |
| Registration allowed | **Create an account** link | Retain optional name, visible ten-character minimum, new-password autocomplete and a route back to sign-in. Hide registration when disabled. |
| GitHub mode | **Continue with GitHub** or the existing configuration error | Keep provider gating. Never present an unavailable action. |

**Interaction details**

- Use persistent labels, 16 px input text, 48–50 px controls and a visible focus ring. Put the password toggle inside its own 44 px hit area with room for typed text.
- On short screens or when the keyboard opens, allow vertical scrolling. Keep the focused field and submit button reachable. Avoid fixed footers covering inputs.
- Keep the button width stable during submission. Show “Signing in…” or “Creating account…” and prevent repeat submission. Announce errors, retain the email and provide a clear retry path. Preserve the existing safe provider error messages.
- Check dark mode, long errors and enlarged text. Keep the brand mark crisp, labels readable and secondary actions distinguishable without relying on color alone.

## 2. Make navigation predictable

In [AppShell.tsx](../frontend/src/layouts/AppShell.tsx), keep the desktop sidebar. At the existing phone breakpoint replace BottomNav and MoreSheet with one modal left drawer. Reuse the destination registry, project-aware paths and permissions. Remove the reserved bottom-bar space too.

- **Header** — 56 px tall, with a left menu button, active agent or page title and a contextual action. Use “Open navigation” and “New conversation” as accessible labels. Outside chat, offer New agent where useful. Truncate long names visually while keeping the full accessible name.
- **Drawer** — width min(85vw, 320px), dimmed backdrop, 220 ms slide and reduced-motion support. Put New agent and Search first, followed by My agents (Projects), Marketplace, Run and History. Recent agents use real available records only. Hide an empty recent list. Group Pipeline, Test Lab, Export and Runtime under Developer tools. Keep Settings and account actions reachable on short screens.
- **Behavior** — mark the active page, expose expanded state, focus the close button, contain focus and prevent background scrolling. Close on selection, backdrop, explicit close or Escape. Restore focus to the trigger on dismissal. Optional swipe dismissal must coexist with canvas gestures and browser back navigation.
- **Continuity** — preserve the selected project, version, current conversation, scroll position and unsent text when opening and closing the drawer. Keep drafts scoped to their agent and thread. Keep the project picker available for actions requiring an agent.

## 3. Give creation and chat the available space

**Create** opens with “What would you like to build?” and a multiline “Describe your agent…” input. Offer a few editable prompts, such as “Summarize my documents”. Keep the chosen model visible and additional settings expandable. Show the real planner choice, failures and review step before approval. Preserve existing approval and export behavior.

**Chat** currently stacks project actions, tabs, conversation selection and the bottom bar around the thread. Move the project actions into the drawer and use the agent title to open Overview, Chat, Knowledge, Tools and conversation history. Keep switching threads distinct from run History. Show a clear affordance beside the title when it opens a menu.

Use a single scrolling thread, restrained user bubbles and full-width assistant text. Anchor a growing composer above the keyboard with “Message your agent…” and an accessible send button. Keep Enter/Shift+Enter help on desktop. Allow multiline input on phones. Respect safe-area insets, dynamic viewport height and keyboard changes. Scroll wide code blocks within their own bounds. Keep the reader's position when reviewing older replies.

## 4. Visual and release criteria

Use existing theme tokens with one blue accent, neutral surfaces, subtle dividers, 16 px body text, 24–28 px welcome heading, 12 px button corners and 24 px composer corners. Target 44 × 44 px minimum tap areas, 4.5:1 normal-text contrast and 3:1 control contrast. Verify both themes.

Ship sign-in first, then navigation, then creation and chat. For each implementation PR attach before/after screenshots and record results against the relevant checks below.

- [ ] At 320, 360, 375, 390, 412, 430 and 768 px, verify no page-level horizontal scroll, clipped actions or hidden fields. Repeat in landscape, at enlarged text size and on desktop at 1440 × 900.
- [ ] Check embedded and direct entry, provider return, cancellation, disabled registration, email errors, loading and retry. Confirm a direct deep link returns to the intended destination.
- [ ] Open every former bottom-bar and More destination. Check keyboard navigation, focus restoration, screen-reader labels, reduced motion and a long agent list.
- [ ] Create an agent, review the draft, open chat, type a message, dismiss the drawer and verify the draft remains. Switch threads and confirm no draft appears in the wrong thread.
- [ ] Check iOS Safari and Android Chrome with a real keyboard open. Verify the last message, composer and send action remain reachable.
- [ ] Update existing More-sheet assertions in mobile_touch.py to exercise the drawer. Retain the search, canvas and landscape checks. Refresh the guide and screenshots when the UI ships.

Use the [development checks](../scripts/dev/README.md) with the documented platform setup. Run the frontend build, hf_signin_check.py, mobile_audit.py, mobile_touch.py and desktop_check.py. Record skipped checks separately. After deployment use hf_space_entry.py to compare the live Space and direct entry.
