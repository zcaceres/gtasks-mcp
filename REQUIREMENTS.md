# Google Tasks MCP Requirements

What is true however Google Tasks MCP is used: terminology, rules, invariants (I#), decisions (D#) and open questions (U#).
One numbering covers every journey; a new decision, question or invariant takes the next number, whichever journey
raised it. Everything here says what's true now; git keeps how it got there (`git log --grep D7`). Ids never move: a
number is never reused, a resolved question points to its decision under [Resolved questions](#resolved-questions),
and a withdrawn decision keeps its heading as one line.

What each journey's users can do and see is in its acceptance criteria, which cite these rules:

- **Authentication:** an Operator configures OAuth Client Config, a CLI User logs in via loopback OAuth, checks Auth Status, and logs out, and headless CLI/MCP runs load and refresh OAuth Credentials ([acceptance criteria](docs/journeys/authentication/acceptance-criteria.md)).
- **Task Lists:** an Agent or CLI User lists, retrieves, creates, updates, and deletes Google Task Lists while guarding `@default` ([acceptance criteria](docs/journeys/task-lists/acceptance-criteria.md)).
- **Tasks:** an Agent or CLI User lists, retrieves, searches, creates, updates, moves, deletes, and clears Google Tasks with safe defaults, calendar due dates, and 1-level subtasks ([acceptance criteria](docs/journeys/tasks/acceptance-criteria.md)).
- **MCP Interface:** an Agent connects over MCP `stdio` (`2025-11-25`), discovers and invokes all 19 tools and Task Resources with lazy auth and cross-vendor schema conformance ([acceptance criteria](docs/journeys/mcp-interface/acceptance-criteria.md)).
- **Streamable HTTP:** an Operator starts `gtasks-mcp --http` on `POST /mcp` and an Agent invokes tools and Task Resources statelessly under DNS-rebinding `Host`/`Origin` guards ([acceptance criteria](docs/journeys/streamable-http/acceptance-criteria.md)).
- **CLI & Verification:** a CLI User runs `gtasks auth|lists|tasks` with clean text or `--json`, and an Operator builds `dist/` + slim Node 22 `Dockerfile` and verifies all three Form Factors offline and on demand ([acceptance criteria](docs/journeys/cli-and-verification/acceptance-criteria.md)).
- **Read-Only Mode:** an Operator or CLI User enables `read-only` Access Mode (`GTASKS_READ_ONLY`, `--read-only`, or `tasks.readonly` OAuth scope), hiding mutating MCP tools and refusing all mutations locally before calling Google Tasks API ([acceptance criteria](docs/journeys/read-only-mode/acceptance-criteria.md)).

## Sources

Where the context came from: briefs, documents, designs, tickets, code, people. Re-read them before deciding
something they cover.

- [README.md](README.md): v2.0.0 overview, OAuth 2.0 setup, 19 MCP tools, O(1) Task Resources, CLI usage, Streamable HTTP, read-only mode, Docker, and environment variables.
- [package.json](package.json): package metadata (`gtasks` v2.0.0), binaries (`gtasks-mcp`, `gtasks`), scripts, and minimal runtime dependencies (`@modelcontextprotocol/sdk`, `google-auth-library`, `zod`).
- [src/](src/): Functional DDD implementation (`shared/`, `auth/`, `tasklists/`, `tasks/`, `mcp/`, `http/`, `cli/`, `app/`, `integrations/`, `index.ts`, `cli.ts`) and slim multi-stage Node 22 [Dockerfile](Dockerfile).
- [site/](site/) & [.github/workflows/](.github/workflows/): static landing page + `llms.txt` deployed to `gtasks.zach.dev` via GitHub Pages and CI workflow.
- Legacy v0.0.1 archive (preserved in git history prior to `dd/release-v2`): original `@modelcontextprotocol/server-gtasks` implementation, `smithery.yaml`, and old `Dockerfile`.
- `github-archive/` (local gitignored snapshot, 2026-09-27) & live GitHub (`zcaceres/gtasks-mcp`, checked 2026-11-30; Issue `#40` & PRs `#41`–`#44` by `nijaba`, reviewed 2026-12-20): open issues (`#4`, `#6`, `#7`, `#8`, `#10`, `#11`, `#13`, `#18`, `#30`, `#40`), PRs (`#5`, `#12`, `#19`, `#21`, `#23`, `#27`, `#31`, `#33`, `#34`, `#36`, `#41`–`#44`), and Dependabot alerts (`CVE-2025-66414`, `CVE-2026-111769`).
- `~/fetch-mcp` (`REQUIREMENTS.md`, `AGENTS.md`, `site/`, `.github/workflows/`): sibling project reference for DD architecture, dual CLI + MCP (`stdio` / Streamable HTTP) form factors, cross-vendor MCP conformance, and GitHub Pages landing page (`*.zach.dev`).
- Google Tasks API v1 REST reference (`developers.google.com/workspace/tasks/reference/rest`, reviewed 2026-11-30): `tasklists` & `tasks` resources, `tasks.move` (`destinationTasklist`/`parent`/`previous`), `tasks.list` filters (`showCompleted`/`showHidden`/`showDeleted`/`showAssigned`/`dueMin`/`dueMax`), `webViewLink`/`assignmentInfo`, field/account limits, and OAuth scopes.

## Terminology

The vocabulary. Documents, code and harness commands use these words and no others; a new word, or a change to one,
is a decision. Each entry cites the decisions behind it. An entry marked *(proposed)* was inferred, not confirmed. A
noun marked *(derived)* is computed from others, never stored, and its entry says how.

### Actors

- **Agent:** an untrusted MCP client or AI model invoking tools and reading resources over MCP (`stdio` or Streamable HTTP) (D1, D5).
- **CLI User:** a local human or script invoking `gtasks` directly from the terminal (including interactive OAuth login and task/list commands) (D1, D5).
- **Operator:** the person or runtime configuring OAuth key/credential paths, HTTP bind address, and defaults via environment variables or startup flags (D5, D6).

### Nouns

- **OAuth Client Config:** Google OAuth 2.0 client credentials (`clientId`, `clientSecret`, optional `redirectUri`) loaded from `GTASKS_OAUTH_KEYS_PATH`, inline `GTASKS_CLIENT_ID`/`GTASKS_CLIENT_SECRET`, or the OS user config directory (D6).
- **OAuth Credentials:** persisted user OAuth tokens (`accessToken`, `refreshToken`, `expiryDate`, `scope`) stored with `0600` permissions in the OS user config directory or `GTASKS_CREDENTIALS_PATH` (D6).
- **Task List:** a named collection of Google Tasks (`id`, `title`, `updated`, `selfLink`), including the user's non-deletable `@default` list (D2, D8).
- **Task:** a Google Tasks item belonging to a Task List (`id`, `taskListId`, `title`, `notes`, `status`, `due`, `deadline`, `completed`, `parent`, `position`, `hidden`, `deleted`, `links`, `webViewLink`, `assignmentInfo`, `updated`, `etag`) (D2, D8).
- **Task Status:** `"needsAction"` or `"completed"` (D2, D8).
- **Due Date:** a calendar date (`YYYY-MM-DD`, accepting an ISO 8601 date prefix without local-timezone drift) normalized to `YYYY-MM-DDT00:00:00.000Z` for Google Tasks API v1 (D10).
- **Deadline:** the calendar date (`YYYY-MM-DD`) by which a Task must be done, distinct from its Due Date (when it is planned); Google Tasks API v1 sends it as `deadline.date` (D41).
- **Assignment Info:** read-only origin metadata for tasks assigned from external Google Workspace surfaces (Google Docs `driveResourceInfo` or Google Chat `spaceInfo`) (D2).
- **Task Resource:** an MCP Resource addressing a Task via `gtasks:///lists/<taskListId>/tasks/<taskId>` (with Resource Template `gtasks:///lists/{taskListId}/tasks/{taskId}`) (D9).
- **Task Tree** *(derived)*: the Tasks of a Task List as an outline, each top-level Task with its subtasks nested under it in position order; computed from listed Tasks, never stored (D39).
- **Account:** a name for one signed-in Google account's OAuth Credentials; `default` is the original credentials file (D43).
- **Task Outline:** text giving several Tasks to create in order, one title per line, an indented line being a subtask of the line above it (D40).
- **Page:** a bounded slice of Task Lists, Tasks, or Task Resources paired with an optional opaque next-page cursor (D2, D7, D9).
- **Structured Content:** the JSON object a successful MCP tool call returns beside its text (`structuredContent`), whose shape each tool declares in its `outputSchema`: Task Lists and Tasks as their nouns' fields, plus the page token or search flags the text shows (D37).
- **Form Factor:** one of the three supported interfaces (`cli`, `mcp-stdio`, `mcp-http`) (D1).
- **Access Mode** *(derived)*: `"read-only"` or `"read-write"`, computed from `--read-only`, `GTASKS_READ_ONLY`, and stored OAuth Credentials scope, never stored (D30, D31, I1).
- **Auth Status** *(derived)*: whether OAuth Client Config and OAuth Credentials are present, expired, and their effective Access Mode; computed from config, credentials, environment, and Clock, never stored (D6, D13, D30).
- **MCP Tool Catalog** *(derived)*: the set of MCP tools advertised by `gtasks-mcp` — all 19 tools by default or the 7 read-only tools when started in `read-only` Access Mode — computed from static tool definitions and startup Access Mode, never stored (D8, D12, D30, D32, D43).

### Verbs

- **resolve client config:** load and validate OAuth Client Config from OS Environment or Local Filesystem using strict precedence (D6, D14).
- **authenticate:** run a loopback OAuth 2.0 flow (`127.0.0.1:0`, CSRF `state`, PKCE `S256`) for a CLI User and persist OAuth Credentials with `0600` permissions (D6, D13, D16).
- **refresh credentials:** obtain a new access token when expired (or within the 60s buffer) and persist merged OAuth Credentials without clobbering an existing `refreshToken` (D6, D15).
- **logout:** best-effort revoke stored OAuth Credentials at Google OAuth 2.0 and always delete the local credentials file (D13).
- **list task lists / get task list / create task list / update task list / delete task list:** manage Task Lists (guarding `@default` from deletion) (D2, D8).
- **list tasks / get task / search tasks / create task / update task / move task / delete task / clear completed tasks:** manage Tasks within or across Task Lists (D2, D7, D8).
- **outline task tree / move task tree / complete task tree / create tasks from outline / undelete task:** view a Task List as a **Task Tree** (`D39`), orchestrate multi-step subtask moves, completions, and outline creation (`D40`), and restore unpurged deleted Tasks (`D42`).
- **resolve task list title:** find the one Task List whose title matches a given title exactly, ignoring case and surrounding spaces, refusing an unknown or ambiguous title (D38).
- **list task resources / read task resource:** paginate active Tasks across Task Lists as Task Resources using an opaque composite cursor (omitting `nextCursor` on the final page) and retrieve a single Task Resource in O(1) by URI (D9, D25, D31).

## External Systems

Everything outside the system that it talks to, time included. Each is mocked in `src/integrations/<system>/`. When a
system computes a value for us, its rule for it is recorded here, as that system's, not as a D#.

| System | What we need from it | Source |
|---|---|---|
| Google Tasks API v1 | Direct REST v1 calls over native `fetch` (`tasklists` `list`/`get`/`insert`/`patch`/`delete` and `tasks` `list`/`get`/`insert`/`patch`/`move`/`delete`/`clear`); enforces title ≤ 1,024 chars, notes ≤ 8,192 chars, 1-level subtask nesting, date-only `due`, non-deletable `@default`, and read-only restrictions on externally assigned tasks | D2, D7, D8, D11 |
| Google OAuth 2.0 | Loopback authorization code exchange and token refresh via `google-auth-library` for `https://www.googleapis.com/auth/tasks` or `https://www.googleapis.com/auth/tasks.readonly` scope | D2, D6, D11, D30 |
| Local Filesystem | Reading OAuth Client Config and reading/writing OAuth Credentials with `0600` permissions under the OS user config dir | D6 |
| OS Environment | Operator configuration (`GTASKS_OAUTH_KEYS_PATH`, `GTASKS_CREDENTIALS_PATH`, `GTASKS_CLIENT_ID`, `GTASKS_CLIENT_SECRET`, `GTASKS_READ_ONLY`, `GTASKS_ALLOWED_HOSTS`, `GTASKS_ALLOWED_ORIGINS`, `GTASKS_API_BASE_URL`) | D5, D6, D26, D28, D30, D33 |
| Local Browser / Loopback HTTP | Opening or printing the Google OAuth consent URL and receiving the localhost callback during explicit `gtasks auth` | D6 |
| Clock | Token expiry checks, request timeouts, and MCP tool call deadlines | D6, D44 |

## Functional Requirements

### Authentication
- A CLI User can `authenticate` via a direct `OAuth2Client` localhost loopback flow (`127.0.0.1:0`, CSRF `state`, PKCE `S256`, `120s` timeout, optional `--no-browser` and `--read-only`), inspect **Auth Status**, and `logout` (best-effort Google revocation + always removing the local credentials file); OAuth Credentials are persisted with `0600` permissions in the OS user config directory or `GTASKS_CREDENTIALS_PATH`, while OAuth Client Config resolves with strict precedence across inline env vars, `GTASKS_OAUTH_KEYS_PATH`, and the OS user config directory (D6, D13, D14, D16, D30, I2).
- Expired access tokens (within 60s of expiry or missing an access token while a refresh token is present) are refreshed via `refresh credentials` and persisted by merging onto existing OAuth Credentials without clobbering `refreshToken`, failing explicitly on `invalid_grant` (without deleting the file) or storage write errors (D6, D15, I2).
- Headless MCP servers (`stdio` and Streamable HTTP) never auto-launch interactive browser OAuth flows and return explicit typed errors when credentials are missing or invalid (D1, D6, I3).

### Task Lists & Tasks
- An Agent or CLI User can `list task lists`, `get task list`, `create task list`, `update task list`, and `delete task list`, with `@default` protected against deletion and title limits enforced consistently with Google Tasks API v1 (D2, D8, I4).
- An Agent or CLI User can `list tasks`, `get task`, `search tasks`, `create task`, `update task`, `move task`, `delete task`, and `clear completed tasks`, including 1-level subtask nesting (`parent`), sibling ordering (`previous`), cross-list moves (`destinationTasklist`), and server-side list filters (`dueMin`, `dueMax`, `showCompleted`, `showHidden`, `showAssigned`) (D2, D7, D8, D20, D21, D22).
- `list tasks` defaults to the `@default` Task List, hides completed tasks by default (`includeCompleted: false`; setting both `showCompleted` and `showHidden` accurately when `true`), and defaults to `maxResults: 20` (max `100`) (D7).
- `update task` uses partial patch semantics without requiring a legacy `uri` parameter, allows explicit clearing of optional fields (`notes`, `due`), and normalizes **Due Date** as a calendar date (`YYYY-MM-DD` → `YYYY-MM-DDT00:00:00.000Z`) without local-timezone drift (D8, D10).
- `search tasks` reports the accurate matched task count, and task outputs surface `webViewLink` and `assignmentInfo` cleanly without `undefined` or `[object Object]` artifacts (D2, D8, D10).

### Interfaces & MCP Resources
- The MCP server (`gtasks-mcp`, over `stdio` or Streamable HTTP via `--http`) exposes 19 Terminology-aligned tools (`tasklists_{list,get,create,update,delete}`, `tasks_{list,get,search,tree,create,update,move,delete,clear,move_tree,complete_tree,create_many,undelete}`, and `accounts_list`), returns each successful result as text plus **Structured Content** matching the tool's `outputSchema`, and maps typed domain errors to `isError: true` text results (D1, D8, D10, D12, D37, D39, D40, D42, D43).
- The MCP server exposes **Task Resources** at `gtasks:///lists/<taskListId>/tasks/<taskId>` with Resource Template `gtasks:///lists/{taskListId}/tasks/{taskId}`, supporting O(1) `resources/read` and composite-cursor `resources/list` that omits `nextCursor` when complete (D2, D9).
- The local CLI (`gtasks`) exposes `auth` (`login`, `status`, `logout`), `lists`, and `tasks` subcommands over the same domain core, outputting clean structured text by default, supporting `--json` for machine-readable output, and writing typed errors to `stderr` with exit code `1` (D1, D8, D10, D13).

## Non-Functional Requirements

- **Security & Secret Hygiene:** OAuth Credentials are stored with `0600` permissions, secrets (`clientSecret`, `accessToken`, `refreshToken`, bearer tokens) are always redacted from errors/logs/outputs, and Streamable HTTP validates `Host` and `Origin` headers (`403` on mismatch) to prevent localhost DNS rebinding (D6, D12, I2, I5, I6).
- **Dependency Minimalism & Vulnerability Posture:** Uses `google-auth-library` + a lightweight typed Google Tasks API v1 REST client over native `fetch` (replacing `googleapis` and `@google-cloud/local-auth`) and upgrades `@modelcontextprotocol/sdk` to latest stable, clearing open Dependabot alerts (`CVE-2025-66414`, `CVE-2026-111769`) (D4, D11).
- **Cross-Vendor MCP Conformance:** Conforms to MCP `2025-11-25` across Anthropic (Claude), Google (Gemini), and OpenAI clients with strict `additionalProperties: false` tool schemas, accurate `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint` annotations, stateless Streamable HTTP on `POST /mcp`, and clean `stdio` `stdout` JSON-RPC hygiene (D1, D12, I3, I5).
- **Runtime, Toolchain & Distribution:** Built and tested with Bun (`bun test`, `bun build --target node`, committed `bun.lock`, `tsc --noEmit`, Biome, DD harness), emitting Node.js `>= 22` LTS and Bun compatible `dist/` bundles for `gtasks` v2.0.0 plus a slim multi-stage Node 22 `Dockerfile`, and a static landing page and `llms.txt` in `site/` deployed to `gtasks.zach.dev` without adding runtime dependencies or assets to the npm package (D3, D4, D27).

## Invariants

Statements that must always be true, however the system is used, in whatever order things happen, and whatever data
the outside world sends.

**Status:** *Decided* invariants follow from a decision or requirement (the source column), or were confirmed
directly. *Proposed* ones were inferred while building and need confirming. *Placeholder* ones describe a stand-in
for an undecided rule and will change with it.

| # | Invariant | Source | Status |
|---|---|---|---|
| I1 | Whenever effective Access Mode is `read-only` (from `--read-only`, `GTASKS_READ_ONLY=true`, or `tasks.readonly`-only stored credentials), every mutating operation is refused locally before calling Google Tasks API across CLI, MCP `stdio`, and Streamable HTTP. | D30 | Decided |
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

- **Decided (2026-12-01):** In scope are full Task List CRUD (guarding `@default`), full Task CRUD + search + clear (with Google Tasks API v1 server-side filters and `webViewLink`/`assignmentInfo`), Task Move & 1-level Subtasks (`destinationTasklist`/`parent`/`previous`), MCP Resources (D9), and defense-in-depth read-only mode (D30, I1). Google Calendar integration (`#19`) and legacy HTTP+SSE transport are out of scope.

### D3. Breaking v2.0.0 release, package identity, and landing page

- **Decided (2026-12-03):** The decision-driven redesign ships as a breaking `v2.0.0` release under the npm package name `gtasks` (replacing legacy `@modelcontextprotocol/server-gtasks` v0.0.1; shipping both the `gtasks` CLI binary and the `gtasks-mcp` MCP server binary), allowing tool names, CLI subcommands, env vars, and schemas to align cleanly with Terminology. A static landing page and `llms.txt` docset authored in `site/` deploys to GitHub Pages at `gtasks.zach.dev` without adding runtime assets or dependencies to the npm package.

### D4. Bun toolchain and Node.js `>= 22` LTS + Bun runtime floor

- **Decided (2026-11-30):** Keep Bun (`bun test`, `bun build --target node`, committed `bun.lock`) as the development, test, and build toolchain, adding `tsc --noEmit` typechecking, Biome linting, and a Bun-runnable DD harness + `scenarios/` runner. Published `dist/` bundles target Node.js `>= 22` LTS and Bun, with runtime dependencies upgraded to latest stable versions (clearing legacy `@modelcontextprotocol/sdk` Dependabot alerts).

### D5. Canonical actors

- **Decided (2026-12-01):** The system recognizes three actors: **Agent** (MCP client over `stdio` or Streamable HTTP), **CLI User** (local human or script invoking `gtasks`), and **Operator** (configures credential paths, HTTP bind address, read-only Access Mode, and defaults via env vars or startup flags; D30).

### D6. OAuth credential storage, loopback flow, and refresh persistence

- **Decided (2026-11-30):** Auth uses canonical env vars (`GTASKS_OAUTH_KEYS_PATH`, `GTASKS_CREDENTIALS_PATH`, or inline `GTASKS_CLIENT_ID` + `GTASKS_CLIENT_SECRET`), defaulting to the OS user config directory (`~/.config/gtasks-mcp/` on macOS/Linux, `%APPDATA%/gtasks-mcp` on Windows) rather than the package install directory (fixing Windows and spaces-in-path bugs `#7`, `#11`, `#30`, `#34`). Saved credentials use `0600` permissions (I2). Drop `@google-cloud/local-auth` in favor of a direct `OAuth2Client` localhost loopback flow triggered explicitly via CLI `auth` (never auto-launched during headless MCP startup, I3), and persist refreshed/rotated tokens via merge without clobbering an existing `refreshToken` (I2).

### D7. Scoped `list tasks` defaults and accurate completion filtering

- **Decided (2026-11-30):** `list tasks` defaults to the `@default` task list (requiring an explicit `taskListId` for another list, or an explicit all-lists option), hides completed tasks by default (`includeCompleted: false`; when `true`, sets both Google Tasks `showCompleted` and `showHidden` accurately so tasks completed in first-party clients are returned), and defaults to `maxResults: 20` (max `100`), preventing eager LLM PII dumps (`#13`).

### D8. Terminology-aligned v2 tool names, CLI binaries, and legacy quirk removal

- **Decided (2026-12-20):** Ship two binaries — `gtasks` (local CLI with `auth`, `lists`, `tasks`, and `mcp` subcommands, where `gtasks mcp` aliases `gtasks-mcp` so `npx -y gtasks mcp` works directly) and `gtasks-mcp` (MCP server for `stdio` and `--http`) — and 19 Terminology-aligned MCP tools: `tasklists_list`, `tasklists_get`, `tasklists_create`, `tasklists_update`, `tasklists_delete`, `tasks_list`, `tasks_get`, `tasks_search`, `tasks_tree` (`D39`), `tasks_create`, `tasks_update`, `tasks_move`, `tasks_delete`, `tasks_clear`, `tasks_move_tree`, `tasks_complete_tree`, `tasks_create_many` (`D40`), `tasks_undelete` (`D42`), `accounts_list` (`D43`). Drop the unused legacy `uri` parameter from `tasks_update`, allow explicit clearing of optional fields (`notes`, `due`, `deadline` per `D41`), fix `tasks_search` match count reporting (`#33`), and surface `webViewLink` (`#36`) and `assignmentInfo`.

### D9. MCP Resource URIs, Resource Template, and composite cursor pagination

- **Decided (2026-11-30):** Task Resources use `gtasks:///lists/<taskListId>/tasks/<taskId>` (enabling O(1) single-call `resources/read` without scanning every list) and expose the MCP Resource Template `gtasks:///lists/{taskListId}/tasks/{taskId}`. `resources/list` uses an opaque composite cursor across pages and omits `nextCursor` when no further page exists (never returning `nextCursor: null`, fixing `#23`).

### D10. Calendar-date Due Date normalization and clean output formatting

- **Decided (2026-11-30):** **Due Date** parses calendar dates (`YYYY-MM-DD`, or takes the literal `YYYY-MM-DD` calendar date prefix from an ISO 8601 string without local-timezone drift) and normalizes to `YYYY-MM-DDT00:00:00.000Z`, rejecting invalid dates with a typed domain error. Default tool and CLI output is clean, human- and agent-readable structured text omitting unset fields (no `undefined` or `[object Object]`), with a `--json` flag in the CLI and typed `isError: true` error results in MCP.

### D11. Lightweight Google Tasks REST client (`google-auth-library` + `fetch`)

- **Decided (2026-11-30):** Replace the `googleapis` monolith and `@google-cloud/local-auth` with `google-auth-library` (OAuth 2.0 only) and a small typed Google Tasks API v1 REST client over native `fetch`, minimizing bundle size and transitive CVE surface while giving full control over timeouts, typed errors, mocking, and cassette replay.

### D12. Streamable HTTP guards, cross-vendor MCP `2025-11-25` conformance, and secret redaction

- **Decided (2026-11-30):** Streamable HTTP (`gtasks-mcp --http [--host 127.0.0.1] [--port 3000]` on `POST /mcp`) runs statelessly per request with strict `Host`/`Origin` localhost DNS-rebinding validation (`403` on mismatch, `404` on unknown paths including `/sse`, `405` on unsupported methods; I5). All 13 MCP tool schemas conform to Anthropic (Claude), Google (Gemini), and OpenAI requirements (`additionalProperties: false`, flat JSON Schema, accurate MCP `2025-11-25` `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint` annotations, clean `stdio` `stdout` hygiene; I3). OAuth tokens and client secrets are always redacted from all error messages, logs, and outputs (I6).

### D13. CLI authentication lifecycle (`login`, `status`, `logout`)

- **Decided (2026-12-01):** The `gtasks auth` CLI exposes `login [--no-browser] [--read-only]` (requesting `https://www.googleapis.com/auth/tasks` or `https://www.googleapis.com/auth/tasks.readonly` per D30, with `access_type=offline` and `prompt=consent`, printing the consent URL and optionally skipping auto-opening the browser), `status [--read-only]` (reporting **Auth Status** *(derived)* without secrets), and `logout` (attempting best-effort Google OAuth token revocation and always deleting the local credentials file, succeeding idempotently if already logged out). Resolves U2.

### D14. Strict OAuth Client Config precedence and OS config directory defaults

- **Decided (2026-11-30):** **OAuth Client Config** resolves with strict precedence: (1) inline `GTASKS_CLIENT_ID` + `GTASKS_CLIENT_SECRET` (failing explicitly if only one is set or either is blank), (2) `GTASKS_OAUTH_KEYS_PATH` (failing explicitly if set to a blank, missing, or malformed file — never silently falling back), (3) default OS user config directory (`$XDG_CONFIG_HOME/gtasks-mcp` or `~/.config/gtasks-mcp` on macOS/Linux; `%APPDATA%\gtasks-mcp` on Windows) reading `gcp-oauth.keys.json` (accepting `{ installed }` or `{ web }` shapes). **OAuth Credentials** resolve from `GTASKS_CREDENTIALS_PATH` (failing if blank) or `<configDir>/credentials.json`.

### D15. Proactive token refresh buffer, `invalid_grant`, and strict persistence

- **Decided (2026-11-30):** `refresh credentials` triggers proactively when `expiryDate` is within `60s` of Clock (or when `accessToken` is absent while `refreshToken` is present). Refreshed tokens are merged onto existing **OAuth Credentials** without clobbering `refreshToken` (I2). On `invalid_grant`, the verb returns a typed error instructing the user to re-run `gtasks auth login` without deleting the local credentials file. If persisting refreshed tokens fails (e.g., read-only filesystem), the verb fails explicitly with a typed storage error rather than silently losing token rotation.

### D16. Loopback OAuth security

- **Decided (2026-12-01):** Interactive loopback `authenticate` binds `127.0.0.1:0` (ephemeral port), enforces CSRF `state` and PKCE (`S256`), and times out after `120s`.

### D17. Withdrawn: see D30

### D18. Task list pagination and validation rules

- **Decided (2026-12-01):** `list task lists` defaults to `maxResults: 20`, validates integer bounds `1`–`100` and non-blank `pageToken`, and omits `nextPageToken` when no further page exists. `create task list` and `update task list` trim leading/trailing whitespace on `title`, rejecting blank titles and titles exceeding `1,024` characters locally before calling Google Tasks API. `get task list`, `update task list`, and `delete task list` reject blank `taskListId`, and `delete task list` refuses literal `@default` locally before calling the API (I4).

### D19. Google Tasks REST client contract

- **Decided (2026-12-20):** The shared Google Tasks API v1 REST client (`D11`) uses native `fetch` calls with a `30s` timeout per attempt, retrying only the transient failures `D36` allows, parses API responses at the edge with Zod, maps HTTP statuses (`400`, `401`, `403`, `404`, `429`, `5xx`) and timeouts/network failures to typed domain errors, and redacts OAuth tokens/secrets from every error message (I6).

### D20. Scoped `search tasks` defaults, matching rules, and per-list scan cap

- **Decided (2026-12-20):** `search tasks` requires a non-blank `query`, defaults to `@default` (with opt-in `allLists: true`, refusing `allLists: true` combined with an explicit `taskListId`), hides completed tasks by default (`includeCompleted: false`), caps results at `maxResults` (default `20`, integer `1`–`100`), matches case-insensitively across `title` and `notes`, reports the exact matched count (`#33`), and enforces a `20`-page (`2,000`-task) per-list scan cap (`MAX_SEARCH_SCAN_PAGES = 20`) — reporting `truncated` with `stoppedBy` (`"scan-cap"` or `"max-results"`, per `D35`) and a text note whenever it stops with unread tasks or lists remaining. Resolves U1.

### D21. Task field validation, explicit clearing, and status transitions

- **Decided (2026-12-01):** `create task` and `update task` enforce trimmed `title` (`1`–`1,024` chars; required on `create`, optional on `update`), `notes` (`≤ 8,192` chars), and calendar-date **Due Date** (`D10`). On `update task`, passing `null` or `""` for `notes` or `due` clears the field (sending `null` in Google Tasks `PATCH`), omitting a field leaves it unchanged, setting `status: "needsAction"` also clears `completed` (`completed: null`), and updates with no fields to change are refused locally.

### D22. `move task` and `allLists` combination rules

- **Decided (2026-12-20):** `move task` accepts any combination of optional `destinationTasklist`, `parent`, and `previous` (omitting all moves the task to the top-level first position), locally refusing blank IDs and self-parenting (`parent === taskId`), while mapping Google Tasks API nesting/recurrence rejections (`400`) to typed errors (D19). On `list tasks`, combining `allLists: true` with an explicit `taskListId` is refused locally; how `allLists: true` pages is `D35`.

### D23. Lazy MCP credential resolution on tool and resource calls

- **Decided (2026-12-01):** `gtasks-mcp` initializes and serves metadata requests (`initialize`, `tools/list`, `resources/templates/list`) even when OAuth Client Config or OAuth Credentials are missing or expired, never launching an interactive browser flow (`I3`). Credentials are resolved and proactively refreshed (`D15`) lazily on each `tools/call`, `resources/list`, and `resources/read` request, returning actionable redacted errors (`isError: true` on tool calls; MCP error on resource calls; `I6`) instructing the user to run `gtasks auth login`.

### D24. Flat cross-vendor JSON Schema for `tasks_update` field clearing

- **Decided (2026-12-01):** To preserve flat, union-free JSON Schema compatibility across Anthropic (Claude), Google (Gemini), and OpenAI (`D12`), `tasks_update` declares optional `notes` and `due` as `type: "string"` (documenting `""` to clear), while its runtime parser accepts both `""` and `null` and maps either to `null` in Google Tasks `PATCH` (`D21`).

### D25. MCP `resources/list` filtering and opaque composite cursor

- **Decided (2026-12-01):** `resources/list` enumerates active tasks (`showCompleted: false`, `showHidden: false`) across all task lists with a default page size of `20`, using an opaque base64url-encoded JSON cursor (`{ l: listIndex, t?: pageToken }`) to step cleanly across pages and lists (`D7`, `D9`). It omits `nextCursor` on the final page (never returning `nextCursor: null`) and rejects malformed cursors cleanly.

### D26. Streamable HTTP startup flags, routing, and loopback/non-loopback DNS-rebinding guards

- **Decided (2026-12-20):** `gtasks-mcp` defaults to `stdio` and enables MCP `2025-11-25` Streamable HTTP with `--http [--host <addr>] [--port <1..65535>]` (defaulting to `127.0.0.1:3000`; `--host` and `--port` require `--http`; unknown flags fail fast). HTTP serves `POST /mcp` exclusively with stateless per-request `StreamableHTTPServerTransport` and `enableJsonResponse: true` (unknown paths including `/sse` return `404`; non-`POST` methods on `/mcp` return `405` with `Allow: POST`). When bound to loopback (`127.0.0.1`, `localhost`, `::1`), `Host` must be a loopback host on the exact bound port or match a `GTASKS_ALLOWED_HOSTS` entry, and any present `Origin` must be a loopback `http:`/`https:` origin or be listed in `GTASKS_ALLOWED_ORIGINS` (`D33`; `403` otherwise; I5). When bound to a non-loopback host, startup warns on `stderr` to run behind an authenticating reverse proxy, `Host` must match `GTASKS_ALLOWED_HOSTS` (or the explicit non-wildcard bound host + port, or any syntactically valid `Host` when bound to `0.0.0.0`/`::` without `GTASKS_ALLOWED_HOSTS`), and any present `Origin` is rejected (`403`) unless listed in `GTASKS_ALLOWED_ORIGINS` (or matching an explicit non-wildcard bound host).

### D27. Slim multi-stage Node 22 `Dockerfile` and removal of `smithery.yaml`

- **Decided (2026-12-01):** Ship a clean slim multi-stage `Dockerfile` (building `dist/` with Bun and running `node dist/index.js` on `node:22-slim` as a non-root user, supporting `stdio` by default or `--http --host 0.0.0.0`) for container/Glama users (`#6`, `#8`), and drop legacy `smithery.yaml`. Resolves U3.

### D28. Offline multi-form-factor replay and on-demand isolated live verification

- **Decided (2026-12-01):** Multi-form-factor verification runs in two modes: (1) `bun run verify:replay` builds `dist/index.js` and `dist/cli.js`, starts a local deterministic `127.0.0.1:0` Google Tasks API v1 mock server, and verifies all three Form Factors (`cli`, `mcp-stdio`, `mcp-http`) against unmodified built `dist/` binaries (routing via `GTASKS_API_BASE_URL`, restricted to `https:` or loopback `http://127.0.0.1` / `http://localhost`); (2) `bun run verify:live` runs on demand (never in default `bun test` or CI) against a real authenticated Google account by creating a dedicated temporary task list (`gtasks-mcp-verify-<timestamp>`), verifying CRUD/search/move/clear/resources across all three Form Factors, and deleting the temporary list in `finally`.

### D29. Local `gtasks` CLI command tree and output contract

- **Decided (2026-12-03):** The `gtasks` binary exposes `mcp [--http [--host <addr>] [--port <n>]] [--read-only]` (aliasing `gtasks-mcp` per D8/D26/D30), `auth` (`login [--no-browser] [--read-only]`, `status [--read-only]`, `logout`), `lists` (`list`, `get`, `create`, `update`, `delete`), `tasks` (`list`, `get`, `search`, `create`, `update`, `move`, `delete`, `clear`), `--help`, and `--version`. Every operational command supports `--json` for machine-readable JSON on `stdout` (defaulting to clean structured text per D10), rejects unknown commands/flags fast, and writes redacted errors to `stderr` with exit code `1` (I6).

### D30. Read-only Access Mode, `tasks.readonly` scope, and defense-in-depth mutation guards

- **Decided (2026-12-20):** **Access Mode** (`"read-only"` | `"read-write"`) is resolved from `--read-only`, `GTASKS_READ_ONLY` (strict boolean: `true`/`1`/`false`/`0`, case-insensitive; any other non-empty value fails fast with a typed error), and stored OAuth Credentials scope (`https://www.googleapis.com/auth/tasks.readonly` without `https://www.googleapis.com/auth/tasks` automatically sets `read-only`). `gtasks auth login --read-only` (or `GTASKS_READ_ONLY=true`) requests `https://www.googleapis.com/auth/tasks.readonly`. When `gtasks-mcp` (`stdio` or `--http`) is started with `--read-only` or `GTASKS_READ_ONLY=true`, `tools/list` advertises only the 7 read-only tools (those annotated `readOnlyHint: true`: `tasklists_list`, `tasklists_get`, `tasks_list`, `tasks_get`, `tasks_search`, `tasks_tree`, `accounts_list`). At execution time across all three Form Factors, all 12 mutating operations (every tool not annotated `readOnlyHint: true`, and every mutating CLI subcommand) are refused locally before calling Google Tasks API whenever effective Access Mode is `read-only` (I1; supersedes D17).

### D31. Task Resource verbs and derived Access Mode in Terminology

- **Decided (2026-12-02):** Add `list task resources` and `read task resource` to Terminology → Verbs (matching the Agent operations on **Task Resource** in `D9` and `D25`), and mark **Access Mode** as *(derived)* in Terminology → Nouns (matching `accessMode` in `src/auth/queries.ts` and `D30`).

### D32. MCP Tool Catalog as a derived noun in Terminology

- **Decided (2026-12-02):** Add **MCP Tool Catalog** *(derived)* to Terminology → Nouns (matching `mcpToolCatalog` in `src/mcp/queries.ts` and `mcp-tool-catalog` in the harness; `D8`, `D12`, `D30`), while treating transport/CLI envelope harness helpers (`mcp-call-tool`, `validate-http-request`, `run-cli`) as protocol/CLI plumbing outside domain Terminology.

### D33. Loopback binds accept allowlisted proxy `Host` and `Origin`

- **Decided (2026-12-20):** A server bound to loopback behind a local reverse proxy (such as `tailscale serve`) receives the proxy's own `Host`. On a loopback bind, `GTASKS_ALLOWED_HOSTS` and `GTASKS_ALLOWED_ORIGINS` add to the loopback `Host`/`Origin` values `D26` accepts, rather than replacing them, so the proxy's hostname is accepted without widening the bind address. Entries match as they do on a non-loopback bind: a `Host` entry without a port matches that hostname on any port, one with a port matches exactly; an `Origin` entry matches its exact `scheme://host[:port]`. With neither variable set, a loopback bind accepts only loopback values (`I5`).

### D34. `.` and `..` are never ids

- **Decided (2026-12-20):** A `taskListId`, `taskId`, `parent`, `previous` or `destinationTasklist` that is `.` or `..` after trimming is refused locally as `invalid_request` before any Google Tasks API call, on every tool, CLI command and Task Resource URI (percent-encoded `%2E` forms included), because a URL collapses such a path segment into another path. Ids that merely contain dots, and `@default`, are unaffected; no other character rule is added, as Google's id format is not published. As a second guard, the REST client (`D19`) never sends a request whose path holds such a segment.

### D35. Every read says when it stopped before the end

- **Decided (2026-12-20):** No read stops silently.
  - `list tasks` with `allLists: true` pages like a single list. It reads the lists in order, each through its own pages, up to `maxResults`, and returns a `nextPageToken` whenever any list or page is left unread (which may yield an empty trailing page if remaining lists are empty). Paging on until there is none reads every task of every list once.
  - That token is opaque. It carries the Task List to go on in, that list's own page token, and a key of the filters. It is accepted only back with `allLists: true` and the same filters (`maxResults` may change). A single-list token is refused with `allLists: true`, and an all-lists token without it. If the Task List it points to is gone, the read is refused, so the caller starts again.
  - `search tasks` reports `truncated` whenever it stopped with tasks or lists left unsearched, and says why (`stoppedBy`: `"scan-cap"` for the per-list scan cap in `D20`, or `"max-results"` when `maxResults` matches stopped the search early). It reports `stoppedBy` in CLI `--json` (`D29`) and appends a text note too.

### D36. Bounded retries for transient Google Tasks API failures

- **Decided (2026-12-20):** The REST client (`D19`) retries a failed attempt at most `3` times. Rate limits (`429`, or `403` with reason `rateLimitExceeded`/`userRateLimitExceeded` or status `RESOURCE_EXHAUSTED`) are retried for every method, waiting for `Retry-After` when Google sends it (capped at `30s`). `5xx` and network failures are retried only for `GET`, `PATCH` and `DELETE`, and timeouts only for `GET`, so a `POST` (create, move, clear) that may have reached Google is never repeated. Without `Retry-After`, the wait is full-jitter exponential backoff from `500ms`, capped at `8s`. Other errors are returned at once. The last attempt's typed, redacted error is returned (`I6`).

### D37. Structured Content and `outputSchema` on every MCP tool

- **Decided (2026-12-20):** Every MCP tool declares an `outputSchema` and returns **Structured Content** on success, keeping the existing text `content` unchanged for clients that read only text. Shapes: `tasklists_list` → `{ taskLists, nextPageToken? }`; `tasklists_get`/`create`/`update` → `{ taskList }`; `tasklists_delete` → `{ deleted: { taskListId } }`; `tasks_list` → `{ tasks, nextPageToken? }`; `tasks_get`/`create`/`update`/`move` → `{ task }`; `tasks_search` → `{ query, tasks, truncated, stoppedBy? }`; `tasks_delete` → `{ deleted: { taskListId, taskId } }`; `tasks_clear` → `{ cleared: { taskListId } }`. Task Lists and Tasks carry their nouns' fields, omitting unset ones. Error results (`isError: true`) carry text only. Output schemas use the same portable JSON Schema subset as input schemas (`D12`), without `additionalProperties: false`, so a field Google adds later does not break validation.

### D38. Task Lists by title on MCP tools

- **Decided (2026-12-20):** Every MCP tool that takes `taskListId` also takes `taskListTitle` in its place, and `tasks_move` also takes `destinationTasklistTitle` in place of `destinationTasklist`. `resolve task list title` matches exactly after trimming and ignoring case (partial matches never count). An unknown title is refused as not found, listing up to `20` available titles; a title shared by several Task Lists is refused, naming each with its id. Giving a title and its id together is refused. Arguments and conflicting flags (such as `allLists: true` with `taskListTitle`) are validated locally before listing Task Lists, and titles are resolved only when given and after the read-only refusal (`I1`), so refused calls make no Google Tasks API call. `taskListId` keeps working unchanged, `@default` included. The CLI keeps ids only.

### D39. `tasks_tree`: a Task List as an outline

- **Decided (2026-12-20):** A read-only MCP tool `tasks_tree` returns the **Task Tree** of `@default`, of one Task List (`taskListId` or `taskListTitle`, `D38`), or of every Task List (`allLists: true`, refused with a list or list title, as in `D22`/`D38`). It hides completed tasks unless `includeCompleted: true` (as `D7`) and leaves out deleted and externally assigned tasks. It reads at most `20` pages of `100` tasks per Task List (as `D20`), saying so when it stops early. A subtask whose parent was not read (a hidden completed parent) is shown at the top level. Text is an indented outline per Task List; Structured Content (`D37`) is `{ taskLists: [{ taskList, tasks, truncated }] }`, each task carrying its `subtasks`. It is in the read-only MCP Tool Catalog (`D30`), alongside `accounts_list` (`D43`).

### D40. Multi-call subtask orchestration tools (`tasks_move_tree`, `tasks_complete_tree`, `tasks_create_many`)

- **Decided (2026-12-20):** Add three multi-call MCP tools that collapse N+1 API calls into one while keeping single-call moves on `tasks_move` (omitting `tasks_indent`/`tasks_outdent` to keep the tool catalog lean):
  - `tasks_move_tree` moves a top-level Task to `destinationTasklist`/`destinationTasklistTitle` (optionally after a top-level `previous`), then moves each subtask still in the source list under it in order, stopping with remaining source subtasks named on failure (no rollback). Structured Content is `{ task, subtasks }` (`D37`).
  - `tasks_complete_tree` marks every open subtask completed in position order, then the Task itself, refusing when all are already completed and naming remaining open tasks on partial failure. Structured Content is `{ tasks }` (`D37`).
  - `tasks_create_many` creates up to `50` Tasks (`MAX_CREATE_MANY_TASKS`) in order from a **Task Outline** (indented lines become subtasks of the top-level line above; leading `- `, `* `, `• `, `[ ] `, and `- [ ] ` markers are stripped; blank lines skipped), validating the entire outline before any create, never retrying creates (`D36`), and reporting what was created on partial failure. Structured Content is `{ tasks }` with nested `subtasks` (`D37`); not idempotent.

### D41. Task Deadline

- **Decided (2026-12-20):** Google Tasks API v1 (discovery revision `20261215`) has a `deadline` field, `{ date: { year, month, day } }`, separate from `due`. A Task carries it as a **Deadline** (`YYYY-MM-DD`), shown in text and Structured Content (`D37`) when set. `tasks_create` and `gtasks tasks create --deadline` take an optional `deadline`; `tasks_update` and `gtasks tasks update --deadline`/`--clear-deadline` set it or clear it (`""`/`null` sent to Google as `deadline: null` on `tasks.patch`), parsed like Due Dates (`D10`, `D29`). Google refuses a deadline on a recurring Task; that error is passed through (`D19`).

### D42. `tasks_undelete`

- **Decided (2026-12-20):** Google Tasks keeps a deleted Task flagged `deleted: true` until it purges it, and `tasks.patch` with `deleted: false` restores non-assigned tasks (verified against Google Tasks API v1 discovery revision `20261215`). `tasks_undelete` restores one Task by id; it does not restore its subtasks. An agent finds the id with `tasks_list` `showDeleted: true`, where deleted Tasks are marked `deleted`. A Task Google no longer has is refused as not found, saying it may have been purged. Restoring a Task that is not deleted changes nothing, so it is idempotent. Structured Content is `{ task }` (`D37`); it is mutating (`I1`, `D30`).

### D43. Several Google accounts

- **Decided (2026-12-20):** One installation can hold several signed-in **Accounts**. `default` keeps today's credentials file (`GTASKS_CREDENTIALS_PATH` or `<configDir>/credentials.json`, `D14`), so existing setups need no change. A named Account (1-32 lowercase letters, digits, `-` or `_`, starting with a letter or digit) stores its OAuth Credentials in `<configDir>/accounts/<name>.json` with the same `0600` rules (`I2`); the OAuth Client Config is shared. When `GTASKS_CREDENTIALS_PATH` is explicitly set, named accounts are disabled and `<configDir>/accounts/` is never scanned, preserving single-file isolation (`D14`). Every `gtasks` command takes `--account <name>` (stopping at `--`; `auth login`/`status`/`logout` included; `auth status` shows `account`), and auth/`401` login hints name the Account (`gtasks auth login --account <name>`). Every MCP tool (except `accounts_list`) takes an optional `account` (defaulting to `default`); unknown tools and server-level read-only mutations are refused before account lookup (`I1`). A read-only MCP tool `accounts_list` returns Accounts with stored credentials (`default` first when signed in) as `{ accounts: [{ name, isDefault }] }` (`D37`). Each Account has its own Access Mode from its scope (`D30`); `--read-only` and `GTASKS_READ_ONLY` apply globally (`I1`). MCP Resources (`D9`) use `default` only. Accounts are not linked to Google email addresses: the `tasks` scope cannot read them.

### D44. One MCP tool call stops calling Google Tasks API after `120s`

- **Decided (2026-12-20):** Every MCP tool call has a `120s` deadline (`MCP_TOOL_CALL_DEADLINE_MS`), measured on the Clock from when the call starts. It is checked before each Google Tasks API call the tool makes (title lookups included, `D38`) and threaded into the REST client retry loop (`D19`, `D36`) so retries never sleep or fire past the remaining budget. Once passed, no further call is sent and the tool returns `isError: true` naming how many Google Tasks API calls it made (and what multi-step tools in `D40` completed so far; nothing is rolled back). Each tool call, including one for another Account (`D43`), has its own deadline. MCP Resources and the CLI have none.

### D45. Opt-in build commit metadata in `--version` and MCP `serverInfo`

- **Decided (2026-12-20):** `gtasks --version` (`D29`) and MCP `serverInfo.version` (`D12`) report clean SemVer (`2.0.0`) by default so dev runs, tests, Docker builds without `.git`, and npm releases stay deterministic. When a valid git commit SHA (7–40 hex characters) is explicitly injected at build time via `GTASKS_BUILD_COMMIT`, it is appended as SemVer build metadata (`2.0.0+<sha>`).

## Undecided Questions

*(None — all open questions have been resolved.)*

### Resolved questions

Pointers only, so an old reference to a U# still leads somewhere. The decision says what was decided.

| # | Resolved by |
|---|---|
| U1 | D20 |
| U2 | D13 |
| U3 | D27 |
