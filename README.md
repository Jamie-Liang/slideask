# SideAsk (摘问)

Quote a passage in DeepSeek Harness and ask about it in an independent floating side chat — without touching the original conversation's history, context, or draft.

Requires DSH `0.3.0-rc.5` (`engines.dsh: ^0.3.0-rc.5`).

## Use

1. Select text in the original conversation. The native floating text menu keeps **Quote text** and adds **Ask aside** (localized as “摘问” in Chinese).
2. Click **Ask aside**. A draggable independent floating window opens inside DSH on the right, showing the excerpt for you to check. The original composer is not modified.
3. Type a question and press Enter or click **Send ask**. The first send of each new ask creates a fresh ordinary, persistent DSH Session titled with the SideAsk prefix. Follow-ups go only to that new Session; you can keep asking after an answer finishes.
4. Close (hide) the window with its title-bar close button. An answer already started continues Host-side. Press `Ctrl+Alt+Q` (`⌘⌥Q` on macOS) to hide or summon the current side chat; the **SideAsk** row at the bottom of the sidebar also summons it. DSH's shortcut settings can remap the shortcut.
5. **New ask** leaves the current side chat for another fresh independent question; previously sent Sessions remain available in the Session list. Only an unsent first-ask excerpt draft is protected by discard confirmation. Follow-up drafts are managed by the native DSH composer and are not cleared by hiding, another excerpt, or **New ask** (switching away in the native input follows DSH's own per-Session draft rules).

This is a floating DSH conversation, not a second native OS window: DSH `0.3.0-rc.5` exposes no new-native-window API to plugins and denies `window.open` in the main window. The window floats over DSH, leaves the rest of the app visible, drags, remembers its position, hides, and reopens.

## Conversation-text switch

The **Include original conversation text** switch at the bottom of a draft is opt-in and off by default:

- **Off:** the first prompt is exactly the selected excerpt as a Markdown blockquote plus your typed question. No source-history read is made.
- **On:** on sending the first prompt, SideAsk passively pages through the original Session's events up to that moment and extracts only user-authored text and assistant text blocks. Tool calls/results, reasoning, images/files, system prompts, injected context, and replaced surface messages are excluded. This prose is appended after the excerpt and question in the first user message only. Follow-ups and reopening never reattach it. You can inspect the actual sent text in the new conversation.
- The preference is local per browser origin. Closing/reopening does not refetch or resend it.
- If reading history fails, SideAsk does **not** silently send without it: no Session is created and nothing is sent; the draft stays for retry or turning the switch off.

**New ask** without an excerpt allows a plain independent question; if no source is available the history switch is explicitly unavailable. An unsent excerpt is shown but doesn't create a blank Session until you send.

After the first send is accepted, the floating window mounts the new Session's native DSH transcript and native composer. Continue there using DSH's ordinary follow-up, queue, attachment, and Stop controls. They write only to the new Session, and the same Session's native draft is shared if you open it in the main window — there are not two competing drafts.

## Isolation and storage

| Data | Where | Notes |
| --- | --- | --- |
| Original Session log, context, composer draft | Original Session | Never written by SideAsk. Excerpt comes from your browser selection; opt-in history reads only paginate the source. |
| Ask, answer, follow-ups | New independent Host Session log | Ordinary persistent DSH Session, viewable in the Session list. |
| Current side Session ID, source ID/title, switch preference, window position | Current origin's `localStorage`, key `dsh.sideask.preferences.v1` | Convenience only, not the message source of truth. |
| Unsent first-ask excerpt/question/history prose | Page memory | Survives hiding the window in this page; a page reload loses this first-ask draft. Source prose and unsent first-ask drafts are not copied to local storage. DSH's native composer manages follow-up drafts after acceptance. |

The new Session uses the source Session's working directory so it has the same workspace environment. It is **not** a log-copying fork or a `side` branch; it doesn't copy original events or appear in the original Session's side panel. Closing releases the browser display reference only; already-started Host generation continues. Use the native composer's Stop inside the window to interrupt it.

## Install

This is a no-build local bundle with no third-party dependencies. Install the directory through **Plugins → Add plugin** in DSH Desktop (select `D:\work\slideask`), or via `plugin_manager` where available. Enable the **摘问 · SideAsk** row and refresh/new-open the page. Installation changes the current DSH profile for all Sessions; no DSH installation files are changed.

## Boundaries

- Registers one `sidebar.footer.action`, one `shell.overlay`, one `conversation.chat.selection-actions` action, and an application shortcut. The default shortcut is offered on Desktop and Web for Windows/macOS. Linux Desktop and Web omit the default (Desktop Linux reserves `Ctrl+Alt+Q` in DSH, and registration validates defaults for every platform); use the sidebar row or assign one in shortcut settings there. Styles/listeners/references are disposed with the plugin.
- The native **Quote text** action is preserved. Only the first-ask excerpt composer is custom; after acceptance it hands off to the embedded native Conversation and native composer. SideAsk does not replace `conversation.composer`. Other plugins' custom composer takeovers for the original Session are not rendered inside the floating window.
- Uses public `sessions.create`, `session.rename`, `session.prompt`, and passive `remote.session.events`. No DOM reads of other plugins' UI; floating surface styling uses DSH theme variables.
- Excerpts, questions, and opted-in history go to your configured model provider under DSH's existing billing/privacy/context-window rules. Turning history on increases first-prompt tokens; no automatic truncation or summarization is performed.
- One floating window at a time. No automatic answer retry, side-chat history browser, or multi-window support. Personal shortcut conflicts are reported by DSH's shortcut registry. Hiding does not delete Sessions; use DSH's Session management to delete one. Native follow-up rendering, installation activation, and real model responses remain to be verified in DSH Desktop.

## Tests

```powershell
node --check .\client.js
node --test .\test\core.test.cjs .\test\controller.test.cjs .\test\apply.test.cjs
```

Tests use Node built-ins and a small public-API fixture. They cover formatting, privacy-oriented extraction, default/opt-in first prompts, routing only into the new Session, never resetting a sent Session, failure/retry, ambiguous history pagination, hide/summon/failed reopen references, restored preferences, and the outward slot/shortcut registration contract. They are not end-to-end evidence of a live DSH render, native follow-up composer, installed activation, or real model response; those require verification in DSH Desktop.
