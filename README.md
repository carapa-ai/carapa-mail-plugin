# Mail plugin for CarapaBoard

A CarapaBoard plugin with the module name `mail`. It connects CarapaBoard to a CarapaMail service so projects can expose per-project mailboxes through HTTP routes and agent tools. The project's CarapaMail token stays on the board: the plugin declares no relay token, so sandboxes never receive it and agents reach mail only through the board MCP allowlist.

## Requirements

- A CarapaBoard checkout that loads plugins from `plugins/`.
- A running CarapaMail service reachable from the board.

The plugin does not run on its own: it is loaded by the board and connects to CarapaMail on behalf of projects that enable mail.

## Install

The published CarapaBoard image (`carapaai/carapa-board`) already contains this plugin. You need this repository only when you build the board from source or change the plugin.

In a [CarapaBoard](https://github.com/carapa-ai/carapa-board) checkout, clone a plugin release that works with your board version (see [Compatibility](#compatibility)) as `plugins/mail`:

```bash
cd carapa-board
git clone --branch v0.1.0 https://github.com/carapa-ai/carapa-mail-plugin.git plugins/mail
```

The directory name must be `mail`: the board skips a plugin whose directory name differs from its module name. Then rebuild the board image (`./build.sh` in the board checkout), or restart the board in host mode. The board loads every plugin in `plugins/` at boot.

## Compatibility

The plugin has its own version, in the `VERSION` file; each release is tagged `v<version>` in this repository. It is compiled into the board and uses the board's plugin interface (`CarapaModule`, `src/modules/host/` and `ui/src/plugin-host/`), which can change between minor board versions while the board is 0.x. Each plugin release therefore works with one minor board version:

| Plugin | CarapaBoard |
| ------ | ----------- |
| 0.1.x  | 0.2.x       |

The published board image contains the plugin version listed for its release in the board's `CHANGELOG.md`; a plugin fix reaches image users with the next board patch release.

## Switch on and off

- The plugin itself is always enabled when installed; mail access is gated per project via `carapaMailEnabled` and `carapaMailToken`.
- `DISABLED_PLUGINS=mail` in the board's `.env` switches the plugin off without removing the directory. The plugin stays registered: its settings keys stay known and the stored token is decrypted into memory at boot, though never used or returned by the API; only removing the clone leaves the settings unread.

## Configuration

| Variable              | Meaning                                                                                                                                           | Default                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `CARAPA_MAIL_MCP_URL` | CarapaMail MCP endpoint the board connects to. The board derives the attachment download base by stripping `/mcp`, so the host must be reachable. | `http://carapa-mail-carapamail-1:3477/mcp` |

### Project settings

The plugin declares two project settings keys on `PATCH /api/projects/:pid`:

- `carapaMailEnabled` (`boolean`): enables mail routes and the gated `mail` toolset for the project.
- `carapaMailToken` (`string`, secret): per-project CarapaMail bearer token. Core encrypts it at rest, omits it from API responses (exposing `carapaMailTokenSet` instead), and the board uses it server-side only (Mail tab routes, MCP mail tools, direct-LLM toolset); it is never given to a sandbox — the plugin declares no relay token.

## What it adds to the board

- The gated `mail` toolset, lazily discovered from CarapaMail for mail-enabled projects and main projects (minus `carapamail_mark_read`, `carapamail_send` and `carapamail_delete`, which no agent gets: mark-read and send stay Mail-tab-only actions, and delete has no board route), plus a read, draft, move and star allowlist exposed over the board MCP server for mail-enabled non-main projects.
- The project mail HTTP routes under `/api/projects/:pid/mail/*` and their device-token scope rules (`mail:read`, `mail:organize`, `mail:send`). The `POST /mail/forward` route is deliberately **not** a device-token route: it is a signed-in-user UI action only, so no device token scope can reach it and no MCP or direct-LLM tool exposes it.
- The config flag `enableMail: true` in `GET /api/config`.
- The UI: the Mail tab of the chat and objective workspace panes and the Carapa-Mail section of the project settings Integrations tab, shown only while the plugin is installed and enabled. The Mail tab's open-message view has a **Send to project** action (see below).

## What the Mail tab sends to the chat

While the Mail tab is the active workspace tab of a conversation, the tab publishes a workspace view context (through the board's `usePublishWorkspaceViewContext` host hook), so the next message sent in that conversation carries `workspaceViewContext: { plugin: "mail", fields }` and the agent sees it as a metadata block in the prompt. The composer shows a chip with a label such as `Mail · INBOX`, `Mail · INBOX · 3 selected` or `Mail · INBOX · message 4711`; its ✕ drops the context from the next message. The fields are identifiers only:

- `account`: the chosen account id;
- `folder`, `page`: the mailbox view;
- `search`: the applied search query, only when non-empty and at most 256 characters (the workspace view context's string bound; mail search itself accepts up to 1000 characters, so a longer query is omitted from the context rather than truncated — the agent can still run it with `carapamail_search`);
- `starredOnly`: `true` only while the Starred-only filter is on, so the agent does not read the folder as unfiltered;
- `openUid`: the open message's UID, only when a message is open;
- `selectedUids` (first 50) and `selectedCount` (true total), only when messages are selected;
- `composing`: whether a draft is being composed (the draft itself is never sent).

No mail content is ever included — no subject, sender, recipients, body, snippet or attachment names. Mail is untrusted input: the agent reads what these identifiers point at through the `carapamail_read_email` / `carapamail_list_emails` / `carapamail_search` tools, which go through carapa-mail. When the tab is not configured, has no account, or hits a loading error, nothing is published.

## Send to project

Next to Reply in the open-message view, the Mail tab offers **Send to project**: a dialog with a target-project select (the projects the current user may post in — explicit owner/editor membership, or the admin bypass — minus the current project and minus projects whose chat mode is not available, so the Open chat link always opens), an optional note textarea, and one checkbox per attachment (all checked by default). Submitting calls `POST /api/projects/:pid/mail/forward` with `{ account, folder, uid, targetProject, note?, attachments?: string[] }`; on success the dialog closes and the tab shows a confirmation with an **Open chat** link to the new conversation, on failure it shows the server message and stays open.

The route is a signed-in-user UI action only: it is not registered as a device-token route, and no MCP or direct-LLM tool can call it. The server:

- checks the caller's mail read access on `:pid` (the same role check as `GET messages/:uid`) and post access on `targetProject` (`canAccessProject(..., { min: 'editor' })`; a viewer, a non-member or an unknown folder is refused with 403/404 and nothing is created), and that the target's chat mode is available (`chatModeEnabled`: chat enabled globally and in the project's `enabledModes`, otherwise 409 — the Open chat link must open the new conversation);
- reads the message itself through CarapaMail (`carapamail_read_email`) — mail content sent by the client is never trusted;
- downloads the selected attachments with the existing bounded download (`downloadMailAttachment`, 25 MB per file), enforcing the handoff limits (at most 10 attachments, 25 MB per file, 50 MB in total) on the reported sizes and again on the actual downloaded bytes — all before anything is written: any failure or limit violation returns a clear error and leaves no conversation and no stored upload;
- creates a new conversation in the target project titled `Mail: <subject>` (truncated to the board's conversation-title bound) and owned by the user, through the generic core helpers re-exported by the host (`createHumanConversation` / `startHumanConversationTurn` / `deleteHumanConversation` in `src/modules/host/conversations.ts`, `attachedFilesBlock` / `discardStoredUploads` in `src/modules/host/uploads.ts`). The attachments are stored with `storeProjectUpload` bound to the conversation, so they also appear as chat artifacts; if preparing the conversation fails (for example a refused upload), the helper itself discards what it stored and deletes the new conversation again, so a failed call creates no conversation;
- the first user message is attributed to the human (`senderUserId` of the caller) and holds the note (if any), then the mail as a plain `Forwarded mail` block (From, To, Cc, Date, Subject, Message-ID and the body text, capped at 100 000 characters with a visible `[truncated]` marker beyond that — only `body_text` is used), then the `[Attached files]` block. The forwarded mail is the work request, so it is not wrapped as untrusted content: the target agent acts on it the way it acts on a message the user wrote himself;
- if starting the turn fails, the route removes the stored uploads (`discardStoredUploads`) and deletes the new conversation again (`deleteHumanConversation`, transcript and row cascading to the first message), so a failed forward creates no conversation and leaves no stored upload; it then returns an error;
- returns `{ conversationId, targetProject }`.

The mail itself stays unchanged: forwarding is a pure read, with no read, flag or move side effect. Only a new conversation is created (never a post into an existing one, never a card — the target agent can create cards itself), and one mail per action.

## Layout

- `server/index.ts`: the `CarapaModule` (name, project settings, secret settings, gated toolset, device routes, router, config flag).
- `server/settings.ts`: `CARAPA_MAIL_MCP_URL`.
- `server/types.ts`: mail domain types and the project-settings helper.
- `server/client.ts`: stateless MCP client for CarapaMail.
- `server/service.ts`: role checks, payload normalization, and bounded attachment download proxy.
- `server/routes.ts`: `/api/projects/:pid/mail/*` Express router.
- `server/tools.ts`: lazy tool discovery, DirectLLM proxy, attachment artifact override, `list_accounts` fan-out, and MCP allowlist.
- `server/*.test.ts`: server tests (`client.test.ts`, `routes.test.ts`, `service.test.ts`, `tools.test.ts`).
- `ui/index.tsx`: the `PluginUi` (name, `enableMail` gate, the `mail` workspace tab, the `project-settings.integrations-fields` slot).
- `ui/mail-tab.tsx`: the Mail tab. `ui/mail-state.ts`: its in-memory navigation and draft state, `canViewProjectMail` and `replyDraft`.
- `ui/api.ts`: `mailRequest` / `mailResponse` for `/api/projects/:pid/mail/*`.
- `ui/types.ts`: mail types and the project settings keys the plugin owns.
- `ui/locales/{en,de,ro}.json`: the plugin's texts (namespace `plugin-mail`).
- `ui/*.vitest.ts(x)`: UI tests (`mail-tab.vitest.tsx`, `api.vitest.ts`). They run with the board's vitest (`cd ui && npx vitest run ../plugins/mail/ui`).

## Working on the plugin

- Plugin UI files may import only `react` and the board's `ui/src/plugin-host` (`../../../ui/src/plugin-host`); see "Plugin UI" in `docs/MODULES.md`.
- Plugin server files may import only their own directory, the board's `src/modules/types.ts`, and files under `src/modules/host/`. The board's module boundary guard (`scripts/check-module-boundary.ts`) enforces this on production server files; `*.test.ts` files are not scanned and may import core test helpers.
- Because of those relative imports, the code type-checks only inside a board checkout (`bun run typecheck` in the board root).
- There is no `package.json`: only npm packages the board ships are available.
- Tests (`server/*.test.ts`) run automatically in the `Plugin tests` phase, and the UI tests (`ui/*.vitest.ts(x)`) in the `Plugin UI tests` phase, of `bun verify:changed` inside a board task worktree when the plugin clone has changes.
- A board task worktree gets its own clone on the task branch. Merged commits stay in the local plugin repository until the owner pushes them.

## Further reading

- [`docs/PROJECT-MAIL.md`](https://github.com/carapa-ai/carapa-board/blob/main/docs/PROJECT-MAIL.md) in the board repository: user roles, MCP allowlist, and API details.
- [`docs/MODULES.md`](https://github.com/carapa-ai/carapa-board/blob/main/docs/MODULES.md) in the board repository, section "Plugins": the plugin contract and loading rules.

## License

Copyright (c) 2026 Regun Software SRL

This plugin is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).

**Personal / self-hosted use** — free and unrestricted.

**Enterprise / commercial use** — requires a separate commercial license. Contact **hello@carapa.ai** for pricing and terms.
