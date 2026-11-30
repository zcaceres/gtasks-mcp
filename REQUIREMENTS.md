# Google Tasks MCP Requirements

What is true however Google Tasks MCP is used: terminology, rules, invariants (I#), decisions (D#) and open questions (U#).
One numbering covers every journey; a new decision, question or invariant takes the next number, whichever journey
raised it. Everything here says what's true now; git keeps how it got there (`git log --grep D7`). Ids never move: a
number is never reused, a resolved question points to its decision under [Resolved questions](#resolved-questions),
and a withdrawn decision keeps its heading as one line.

What each journey's users can do and see is in its acceptance criteria, which cite these rules:

<!-- One line per journey, added by /dd-journey:
- **<Journey>:** <who, from where to where> ([acceptance criteria](docs/journeys/<journey>/acceptance-criteria.md)).
-->

## Sources

Where the context came from: briefs, documents, designs, tickets, code, people. Re-read them before deciding
something they cover.

- [legacy/src/](legacy/src/): original Google Tasks MCP server (`index.ts`, `Tasks.ts`, `Auth.ts`, and existing tests).
- [legacy/README.md](legacy/README.md) & [legacy/package.json](legacy/package.json): original package metadata (`@modelcontextprotocol/server-gtasks` v0.0.1), setup guide, and tool/resource list.
- [legacy/Dockerfile](legacy/Dockerfile) & [legacy/smithery.yaml](legacy/smithery.yaml): legacy container and Smithery deployment configs.
- `github-archive/` (local gitignored snapshot, 2026-09-27) & live GitHub (`zcaceres/gtasks-mcp`, checked 2026-11-30): open issues (`#4`, `#6`, `#7`, `#8`, `#10`, `#11`, `#13`, `#18`, `#30`), open PRs (`#5`, `#12`, `#19`, `#21`, `#23`, `#27`, `#31`, `#33`, `#34`, `#36`), and Dependabot alerts (`CVE-2025-66414`, `CVE-2026-111769`).
- `~/fetch-mcp` (`REQUIREMENTS.md`, `AGENTS.md`, `site/`, `.github/workflows/`): sibling project reference for DD architecture, dual CLI + MCP (`stdio` / Streamable HTTP) form factors, cross-vendor MCP conformance, and GitHub Pages landing page (`*.zach.dev`).
- Google Tasks API v1 REST reference (`developers.google.com/workspace/tasks/reference/rest`, reviewed 2026-11-30): `tasklists` & `tasks` resources, `tasks.move` (`destinationTasklist`/`parent`/`previous`), `tasks.list` filters (`showCompleted`/`showHidden`/`showDeleted`/`showAssigned`/`dueMin`/`dueMax`), `webViewLink`/`assignmentInfo`, field/account limits, and OAuth scopes.

## Terminology

The vocabulary. Documents, code and harness commands use these words and no others; a new word, or a change to one,
is a decision. Each entry cites the decisions behind it. An entry marked *(proposed)* was inferred, not confirmed. A
noun marked *(derived)* is computed from others, never stored, and its entry says how.

### Actors

- **Agent:** an untrusted MCP client or AI model invoking tools and reading resources over MCP (`stdio` or Streamable HTTP) (D1, D5).
- **CLI User:** a local human or script invoking `gtasks` directly from the terminal (including interactive OAuth login and task/list commands) (D1, D5).
- **Operator:** the person or runtime configuring OAuth key/credential paths, read-only mode, HTTP bind address, and defaults via environment variables or startup flags (D5, D6).

### Nouns

- **Access Mode:** whether the process allows mutations (`read-write`) or restricts operations to reads (`read-only`), controlled by the Operator or `tasks.readonly` credentials (D2, D5).
- **OAuth Client Config:** Google OAuth 2.0 client credentials (`clientId`, `clientSecret`, optional `redirectUri`) loaded from `GTASKS_OAUTH_KEYS_PATH`, inline `GTASKS_CLIENT_ID`/`GTASKS_CLIENT_SECRET`, or the OS user config directory (D6).
- **OAuth Credentials:** persisted user OAuth tokens (`accessToken`, `refreshToken`, `expiryDate`, `scope`) stored with `0600` permissions in the OS user config directory or `GTASKS_CREDENTIALS_PATH` (D6).
- **Task List:** a named collection of Google Tasks (`id`, `title`, `updated`, `selfLink`), including the user's non-deletable `@default` list (D2, D8).
- **Task:** a Google Tasks item belonging to a Task List (`id`, `taskListId`, `title`, `notes`, `status`, `due`, `completed`, `parent`, `position`, `hidden`, `deleted`, `links`, `webViewLink`, `assignmentInfo`, `updated`, `etag`) (D2, D8).
- **Task Status:** `"needsAction"` or `"completed"` (D2, D8).
- **Due Date:** a calendar date (`YYYY-MM-DD`, accepting an ISO 8601 date prefix without local-timezone drift) normalized to `YYYY-MM-DDT00:00:00.000Z` for Google Tasks API v1 (D10).
- **Assignment Info:** read-only origin metadata for tasks assigned from external Google Workspace surfaces (Google Docs `driveResourceInfo` or Google Chat `spaceInfo`) (D2).
- **Task Resource:** an MCP Resource addressing a Task via `gtasks:///lists/<taskListId>/tasks/<taskId>` (with Resource Template `gtasks:///lists/{taskListId}/tasks/{taskId}`) (D9).
- **Page:** a bounded slice of Task Lists, Tasks, or Task Resources paired with an optional opaque next-page cursor (D2, D7, D9).
- **Form Factor:** one of the three supported interfaces (`cli`, `mcp-stdio`, `mcp-http`) (D1).
- **Auth Status** *(derived)*: whether OAuth Client Config and OAuth Credentials are present, expired, and `read-write` or `read-only`; computed from config, credentials, Access Mode, and Clock, never stored (D5, D6, U2).

### Verbs

- **authenticate:** run a loopback OAuth 2.0 flow for a CLI User and persist OAuth Credentials with `0600` permissions (D5, D6).
- **refresh credentials:** obtain a new access token when expired and persist merged OAuth Credentials without clobbering an existing `refreshToken` (D6).
- **list task lists / get task list / create task list / update task list / delete task list:** manage Task Lists (guarding `@default` from deletion) (D2, D8).
- **list tasks / get task / search tasks / create task / update task / move task / delete task / clear completed tasks:** manage Tasks within or across Task Lists (D2, D7, D8).

## External Systems

Everything outside the system that it talks to, time included. Each is mocked in `src/integrations/<system>/`. When a
system computes a value for us, its rule for it is recorded here, as that system's, not as a D#.

| System | What we need from it | Source |
|---|---|---|
| Google Tasks API v1 | Direct REST v1 calls over native `fetch` (`tasklists` `list`/`get`/`insert`/`patch`/`delete` and `tasks` `list`/`get`/`insert`/`patch`/`move`/`delete`/`clear`); enforces title ≤ 1,024 chars, notes ≤ 8,192 chars, 1-level subtask nesting, date-only `due`, non-deletable `@default`, and read-only restrictions on externally assigned tasks | D2, D7, D8, D11 |
| Google OAuth 2.0 | Loopback authorization code exchange and token refresh via `google-auth-library` for `tasks` or `tasks.readonly` scopes | D2, D6, D11 |
| Local Filesystem | Reading OAuth Client Config and reading/writing OAuth Credentials with `0600` permissions under the OS user config dir | D6 |
| OS Environment | Operator configuration (`GTASKS_OAUTH_KEYS_PATH`, `GTASKS_CREDENTIALS_PATH`, `GTASKS_CLIENT_ID`, `GTASKS_CLIENT_SECRET`, `GTASKS_READ_ONLY`) | D5, D6 |
| Local Browser / Loopback HTTP | Opening or printing the Google OAuth consent URL and receiving the localhost callback during explicit `gtasks auth` | D6 |
| Clock | Token expiry checks and request timeouts | D6 |

## Functional Requirements

### Authentication & Access Control
- A CLI User can `authenticate` via a direct `OAuth2Client` localhost loopback flow (optionally in `read-only` scope) and persist OAuth Credentials with `0600` permissions in the OS user config directory or `GTASKS_CREDENTIALS_PATH`, while loading OAuth Client Config from `GTASKS_OAUTH_KEYS_PATH`, inline `GTASKS_CLIENT_ID`/`GTASKS_CLIENT_SECRET`, or the OS user config directory (D5, D6, I2, U2).
- Expired access tokens are refreshed via `refresh credentials` and persisted by merging onto existing OAuth Credentials without clobbering `refreshToken` (D6, I2).
- Headless MCP servers (`stdio` and Streamable HTTP) never auto-launch interactive browser OAuth flows and return explicit typed errors when credentials are missing or invalid (D1, D6, I3).
- In `read-only` Access Mode (set via Operator `--read-only`, `GTASKS_READ_ONLY=true`, or `tasks.readonly` credentials), mutating MCP tools are omitted from `tools/list` and all mutating verbs are refused in the domain core (D5, I1).

### Task Lists & Tasks
- An Agent or CLI User can `list task lists`, `get task list`, `create task list`, `update task list`, and `delete task list`, with `@default` protected against deletion and title limits enforced consistently with Google Tasks API v1 (D2, D8, I4).
- An Agent or CLI User can `list tasks`, `get task`, `search tasks`, `create task`, `update task`, `move task`, `delete task`, and `clear completed tasks`, including 1-level subtask nesting (`parent`), sibling ordering (`previous`), cross-list moves (`destinationTasklist`), and server-side list filters (`dueMin`, `dueMax`, `showCompleted`, `showHidden`, `showAssigned`) (D2, D7, D8, U1).
- `list tasks` defaults to the `@default` Task List, hides completed tasks by default (`includeCompleted: false`; setting both `showCompleted` and `showHidden` accurately when `true`), and defaults to `maxResults: 20` (max `100`) (D7).
- `update task` uses partial patch semantics without requiring a legacy `uri` parameter, allows explicit clearing of optional fields (`notes`, `due`), and normalizes **Due Date** as a calendar date (`YYYY-MM-DD` → `YYYY-MM-DDT00:00:00.000Z`) without local-timezone drift (D8, D10).
- `search tasks` reports the accurate matched task count, and task outputs surface `webViewLink` and `assignmentInfo` cleanly without `undefined` or `[object Object]` artifacts (D2, D8, D10).

### Interfaces & MCP Resources
- The MCP server (`gtasks-mcp`, over `stdio` or Streamable HTTP via `--http`) exposes 13 Terminology-aligned tools (`tasklists_{list,get,create,update,delete}` and `tasks_{list,get,search,create,update,move,delete,clear}`) and maps typed domain errors to `isError: true` text results (D1, D8, D10, D12).
- The MCP server exposes **Task Resources** at `gtasks:///lists/<taskListId>/tasks/<taskId>` with Resource Template `gtasks:///lists/{taskListId}/tasks/{taskId}`, supporting O(1) `resources/read` and composite-cursor `resources/list` that omits `nextCursor` when complete (D2, D9).
- The local CLI (`gtasks`) exposes `auth`, `lists`, and `tasks` subcommands over the same domain core, outputting clean structured text by default, supporting `--json` for machine-readable output, and writing typed errors to `stderr` with exit code `1` (D1, D8, D10, U2).

## Non-Functional Requirements

- **Security & Secret Hygiene:** OAuth Credentials are stored with `0600` permissions, secrets (`clientSecret`, `accessToken`, `refreshToken`, bearer tokens) are always redacted from errors/logs/outputs, `read-only` Access Mode is enforced by the Operator and domain core, and Streamable HTTP validates `Host` and `Origin` headers (`403` on mismatch) to prevent localhost DNS rebinding (D5, D6, D12, I1, I2, I5, I6).
- **Dependency Minimalism & Vulnerability Posture:** Uses `google-auth-library` + a lightweight typed Google Tasks API v1 REST client over native `fetch` (replacing `googleapis` and `@google-cloud/local-auth`) and upgrades `@modelcontextprotocol/sdk` to latest stable, clearing open Dependabot alerts (`CVE-2025-66414`, `CVE-2026-111769`) (D4, D11).
- **Cross-Vendor MCP Conformance:** Conforms to MCP `2025-11-25` across Anthropic (Claude), Google (Gemini), and OpenAI clients with strict `additionalProperties: false` tool schemas, accurate `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint` annotations, stateless Streamable HTTP on `POST /mcp`, and clean `stdio` `stdout` JSON-RPC hygiene (D1, D12, I3, I5).
- **Runtime, Toolchain & Distribution:** Built and tested with Bun (`bun test`, `bun build --target node`, committed `bun.lock`, `tsc --noEmit`, Biome, DD harness), emitting Node.js `>= 22` LTS and Bun compatible `dist/` bundles for `gtasks-mcp` v2.0.0, plus a static landing page and `llms.txt` in `site/` deployed to `gtasks.zach.dev` without adding runtime dependencies or assets to the npm package (D3, D4, U3).

## Invariants

Statements that must always be true, however the system is used, in whatever order things happen, and whatever data
the outside world sends.

**Status:** *Decided* invariants follow from a decision or requirement (the source column), or were confirmed
directly. *Proposed* ones were inferred while building and need confirming. *Placeholder* ones describe a stand-in
for an undecided rule and will change with it.

| # | Invariant | Source | Status |
|---|---|---|---|
| I1 | In `read-only` Access Mode (set via Operator `--read-only`, `GTASKS_READ_ONLY=true`, or `tasks.readonly` credentials), mutating MCP tools are omitted from `tools/list` and all mutating verbs are refused in the domain core before touching Google Tasks API. | D5 | Decided |
| I2 | OAuth Credentials are always written with owner-only (`0600`) file permissions, and token refresh persistence never clobbers an existing `refreshToken` when Google omits it from a refresh response. | D6 | Decided |
| I3 | Headless MCP server startup (`stdio` or Streamable HTTP) never auto-launches an interactive browser OAuth flow and never writes non-JSON-RPC output to `stdout` in `stdio` mode. | D1, D6 | Decided |
| I4 | The `@default` Task List can never be deleted; attempting to delete it is refused before calling Google Tasks API. | D2, D8 | Decided |
| I5 | In Streamable HTTP mode (`--http`), incoming requests with a disallowed `Host` or `Origin` header are rejected (`403`) to prevent localhost DNS rebinding, and unknown paths (including legacy `/sse`) return `404`. | D1, D12 | Decided |
| I6 | OAuth secrets (`clientSecret`, `accessToken`, `refreshToken`, `Authorization` bearer tokens) are never leaked into error messages, CLI `stderr`/`stdout`, MCP tool results, or harness output. | D6, D12 | Decided |

## Not Yet in Scope

- Google Calendar integration and calendar OAuth scopes (D2; proposed in legacy PR `#19`, deferred to keep least-privilege Tasks scope).
- Legacy HTTP+SSE MCP transport (replaced by MCP `2025-11-25` Streamable HTTP per D1, D2).
- Multi-tenant hosted OAuth server / shared cloud deployment (D1, D2).

## Decision Log

### D1. Three form factors over a shared domain core

- **Decided (2026-11-30):** Google Tasks MCP exposes three supported form factors — an MCP `stdio` server, an MCP `2025-11-25` Streamable HTTP server (`--http`), and a local CLI (handling authentication and all task/task-list operations) — all delegating to one shared pure domain core.

### D2. Core domain scope and explicit non-goals

- **Decided (2026-11-30):** In scope are full Task List CRUD (guarding `@default`), full Task CRUD + search + clear (with Google Tasks API v1 server-side filters and `webViewLink`/`assignmentInfo`), Task Move & 1-level Subtasks (`destinationTasklist`/`parent`/`previous`), MCP Resources (D9), and optional read-only OAuth mode (`https://www.googleapis.com/auth/tasks.readonly`). Google Calendar integration (`#19`) and legacy HTTP+SSE transport are out of scope.

### D3. Breaking v2.0.0 release, package identity, and landing page

- **Decided (2026-11-30):** The decision-driven redesign ships as a breaking `v2.0.0` release under the npm package name `gtasks-mcp` (replacing legacy `@modelcontextprotocol/server-gtasks` v0.0.1), allowing tool names, CLI subcommands, env vars, and schemas to align cleanly with Terminology. A static landing page and `llms.txt` docset authored in `site/` deploys to GitHub Pages at `gtasks.zach.dev` without adding runtime assets or dependencies to the npm package.

### D4. Bun toolchain and Node.js `>= 22` LTS + Bun runtime floor

- **Decided (2026-11-30):** Keep Bun (`bun test`, `bun build --target node`, committed `bun.lock`) as the development, test, and build toolchain, adding `tsc --noEmit` typechecking, Biome linting, and a Bun-runnable DD harness + `scenarios/` runner. Published `dist/` bundles target Node.js `>= 22` LTS and Bun, with runtime dependencies upgraded to latest stable versions (clearing legacy `@modelcontextprotocol/sdk` Dependabot alerts).

### D5. Canonical actors and Operator-controlled Read-Only Mode

- **Decided (2026-11-30):** The system recognizes three actors: **Agent** (MCP client over `stdio` or Streamable HTTP), **CLI User** (local human or script invoking `gtasks`), and **Operator** (configures credential paths, Access Mode, HTTP bind address, and defaults via env vars or startup flags). Read-only mode is Operator-controlled (`--read-only`, `GTASKS_READ_ONLY=true`, or `tasks.readonly` credentials): mutating tools are omitted from `tools/list` and refused by the pure domain core (I1).

### D6. OAuth credential storage, loopback flow, and refresh persistence

- **Decided (2026-11-30):** Auth uses canonical env vars (`GTASKS_OAUTH_KEYS_PATH`, `GTASKS_CREDENTIALS_PATH`, or inline `GTASKS_CLIENT_ID` + `GTASKS_CLIENT_SECRET`), defaulting to the OS user config directory (`~/.config/gtasks-mcp/` on macOS/Linux, `%APPDATA%/gtasks-mcp` on Windows) rather than the package install directory (fixing Windows and spaces-in-path bugs `#7`, `#11`, `#30`, `#34`). Saved credentials use `0600` permissions (I2). Drop `@google-cloud/local-auth` in favor of a direct `OAuth2Client` localhost loopback flow triggered explicitly via CLI `auth` (never auto-launched during headless MCP startup, I3), and persist refreshed/rotated tokens via merge without clobbering an existing `refreshToken` (I2).

### D7. Scoped `list tasks` defaults and accurate completion filtering

- **Decided (2026-11-30):** `list tasks` defaults to the `@default` task list (requiring an explicit `taskListId` for another list, or an explicit all-lists option), hides completed tasks by default (`includeCompleted: false`; when `true`, sets both Google Tasks `showCompleted` and `showHidden` accurately so tasks completed in first-party clients are returned), and defaults to `maxResults: 20` (max `100`), preventing eager LLM PII dumps (`#13`).

### D8. Terminology-aligned v2 tool names, CLI binaries, and legacy quirk removal

- **Decided (2026-11-30):** Ship two binaries — `gtasks` (local CLI with `auth`, `lists`, `tasks` subcommands) and `gtasks-mcp` (MCP server for `stdio` and `--http`) — and 13 Terminology-aligned MCP tools: `tasklists_list`, `tasklists_get`, `tasklists_create`, `tasklists_update`, `tasklists_delete`, `tasks_list`, `tasks_get`, `tasks_search`, `tasks_create`, `tasks_update`, `tasks_move`, `tasks_delete`, `tasks_clear`. Drop the unused legacy `uri` parameter from `tasks_update`, allow explicit clearing of optional fields (`notes`, `due`), fix `tasks_search` match count reporting (`#33`), and surface `webViewLink` (`#36`) and `assignmentInfo`.

### D9. MCP Resource URIs, Resource Template, and composite cursor pagination

- **Decided (2026-11-30):** Task Resources use `gtasks:///lists/<taskListId>/tasks/<taskId>` (enabling O(1) single-call `resources/read` without scanning every list) and expose the MCP Resource Template `gtasks:///lists/{taskListId}/tasks/{taskId}`. `resources/list` uses an opaque composite cursor across pages and omits `nextCursor` when no further page exists (never returning `nextCursor: null`, fixing `#23`).

### D10. Calendar-date Due Date normalization and clean output formatting

- **Decided (2026-11-30):** **Due Date** parses calendar dates (`YYYY-MM-DD`, or takes the literal `YYYY-MM-DD` calendar date prefix from an ISO 8601 string without local-timezone drift) and normalizes to `YYYY-MM-DDT00:00:00.000Z`, rejecting invalid dates with a typed domain error. Default tool and CLI output is clean, human- and agent-readable structured text omitting unset fields (no `undefined` or `[object Object]`), with a `--json` flag in the CLI and typed `isError: true` error results in MCP.

### D11. Lightweight Google Tasks REST client (`google-auth-library` + `fetch`)

- **Decided (2026-11-30):** Replace the `googleapis` monolith and `@google-cloud/local-auth` with `google-auth-library` (OAuth 2.0 only) and a small typed Google Tasks API v1 REST client over native `fetch`, minimizing bundle size and transitive CVE surface while giving full control over timeouts, typed errors, mocking, and cassette replay.

### D12. Streamable HTTP guards, cross-vendor MCP `2025-11-25` conformance, and secret redaction

- **Decided (2026-11-30):** Streamable HTTP (`gtasks-mcp --http [--host 127.0.0.1] [--port 3000]` on `POST /mcp`) runs statelessly per request with strict `Host`/`Origin` localhost DNS-rebinding validation (`403` on mismatch, `404` on unknown paths including `/sse`, `405` on unsupported methods; I5). All 13 MCP tool schemas conform to Anthropic (Claude), Google (Gemini), and OpenAI requirements (`additionalProperties: false`, flat JSON Schema, accurate MCP `2025-11-25` `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint` annotations, clean `stdio` `stdout` hygiene; I3). OAuth tokens and client secrets are always redacted from all error messages, logs, and outputs (I6).

## Undecided Questions

| # | Question | Meanwhile |
|---|---|---|
| U1 | (`tasks` journey) When `tasks_search` runs without a `taskListId`, should it search only `@default` or scan all task lists up to a bounded cap? | Default to `@default` with an opt-in `allLists: true` flag, consistent with D7. |
| U2 | (`authentication` journey) Which CLI auth lifecycle flags/subcommands should ship beyond login (e.g., `auth status`, `auth logout`, `--no-browser` copy-paste mode for remote/SSH)? | Support `gtasks auth login [--read-only] [--no-browser]`, `gtasks auth status`, and `gtasks auth logout`. |
| U3 | (`cli-and-verification` / release) Should we ship an updated `Dockerfile` for container/Glama users (`#6`, `#8`) or drop Docker/Smithery configs entirely in favor of `npx` / global npm install? | Drop broken legacy `Dockerfile`/`smithery.yaml` unless explicitly requested. |

### Resolved questions

Pointers only, so an old reference to a U# still leads somewhere. The decision says what was decided.

| # | Resolved by |
|---|---|
