# One-click MCP connection for Frostflake

Status: design proposal, docs only — no code in this change.
Date: 2026-12-12. Branch: `iris/mcp-connect-design`.
Scope: how a user connects Frostflake to Claude and similar AI clients
in one click, locally and from cloud clients (claude.ai, ChatGPT),
without giving up the product promise: Frostflake is local-first and
end-to-end encrypted; notes are plaintext only on the user's devices;
servers store and forward ciphertext only.

External facts below cite their sources inline. Internal facts cite
this repo (`docs/mcp-http.md`, `crates/pkm-mcp/`).

## 1. Recommendation in one paragraph

Ship two paths behind one settings screen, "AI access":

1. **Local clients (ship first).** A button in Frostflake settings
   installs/registers the local `pkm-mcp` server for clients running
   on the same machine: a downloadable `.mcpb` desktop-extension
   bundle for Claude Desktop (double-click install), and
   preview-and-confirm writes to the well-known config files of
   Claude Code, Cursor and generic MCP clients. Read-only by default,
   folder-scoped, revocable from Frostflake.
2. **Cloud clients (after the relay).** claude.ai and ChatGPT cannot
   reach a local process; they need a public HTTPS MCP URL. The MCP
   endpoint — and its OAuth authorization server — run **on the
   user's device** and are reached through the planned relay
   (`relay.frostflake.dev`) as **TLS pass-through**: TLS terminates
   on the device, so the relay forwards encrypted bytes only and
   never sees tool calls or note content. Consent is shown in
   Frostflake with plain-language scopes (read by default, folders,
   write only with preview). When the device is offline the
   connector simply fails to connect; nothing is queued and no
   plaintext is cached anywhere else.

A hosted "AI gateway" at frostflake.dev that terminates TLS and
proxies tool calls would see everything the agent fetches. That is
stated plainly in section 6.4 and is **not** the recommended default.

## 2. Goals, non-goals, anti-goals

Goals:

- One click (or one confirm) from Frostflake settings to a working
  connection in Claude Desktop, Claude Code, Cursor, claude.ai and
  ChatGPT — the "Capacities-like" experience the user asked for.
- Read-only, folder-scoped access by default; writes only with the
  existing batch preview flow.
- Plain-language consent, per-client revocation, and an audit trail.
- Self-hosting stays open: an advanced user can run the same device
  endpoint behind their own domain/reverse proxy or IdP.

Non-goals (this design):

- No hosted plaintext MCP server at frostflake.dev.
- No changes to sync/E2E cryptography; the relay and the later
  hosted sync server keep storing ciphertext only.
- No directory/marketplace submission work in phase 1 (noted as an
  open question).

Anti-goal: a connection flow that silently grants broad access, or
UI copy that implies "your notes never leave your device" while the
AI provider in fact receives whatever the agent fetches. The honest
copy in section 8 is part of the deliverable, not an afterthought.

## 3. What exists today

`pkm-mcp` already serves the same tools over stdio and Streamable
HTTP (`crates/pkm-mcp/`, see `docs/mcp-http.md`):

- HTTP mode binds loopback only; TLS terminates in a local proxy;
  `Host` allowlist (421 before auth) is the DNS-rebinding defense,
  `Origin` gets 403 unless allowlisted.
- Per-client credentials: clients file (mode 0600) holds only token
  SHA-256 digests; the token alone selects the client; each client
  has its own `read_scope`/`write_scope` folder lists and
  `allow_write` flag; read-only clients have no `edit_note` or
  `apply_batch` tools at all.
- Batch writes with preview (`PKM_BATCH_STATE`), audit log
  (`PKM_AUDIT_LOG`, outside the vault), one replica (sessions in
  memory).

The design below builds on these primitives instead of replacing
them: OAuth issues scoped, short-lived tokens that resolve to the
same per-client scope model.

## 4. Research: how clients connect today

### 4.1 Local clients: one-click installs exist

Claude Desktop ships **Desktop Extensions**: a `.mcpb` file is a zip
archive containing a local MCP server running over stdio plus a
`manifest.json`; Claude Desktop "installs [it] in a single click the
way a browser installs an extension", bundling dependencies so the
user needs no runtime setup, and the server "runs on the user's
machine over stdio, so it can reach local files … without any cloud
infrastructure" [^1]. Users install by double-clicking the `.mcpb`,
dragging it into Claude Desktop, or via Settings → Extensions →
Advanced settings → Install Extension [^1][^2]. Anthropic's launch
post shows the same three-step user flow and the manifest declaring
permissions/configuration [^3]. Desktop Extensions work only inside
the Claude Desktop app (macOS/Windows) [^4]. Note: directory
listings for standalone extensions are deprecated — the directory no
longer accepts `.mcpb` submissions; distribution through the
directory now means including the server in a plugin [^1]. (Verified
again as an open question in §11.)

Claude Code registers servers with `claude mcp add`, writing to
`~/.claude.json` (local scope = this project+user, default; user
scope = all projects) or to a committed `.mcp.json` in the project
root (project scope) [^5][^6]. Frostflake can equivalently write
these files directly with a preview (see §5.2); calling the CLI if
present is more robust, and the design keeps both options.

Cursor offers one-click "Add to Cursor" from its Customize panel
(directory/marketplace entries), and manual config in
`~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project), merged
with project winning on name conflicts [^7][^8].

Claude Desktop's manual path is `claude_desktop_config.json`
(macOS `~/Library/Application Support/Claude/`, Windows
`%APPDATA%\Claude\`) with a `mcpServers` entry of
`command`/`args`/`env`; remote servers are *not* put there but added
as custom connectors [^9][^10]. No standard vendor "deep link to
install" was found in current docs; we do not design around one.
Where a client offers a marketplace/directory (Cursor), listing is a
later phase, not a code dependency.

### 4.2 Remote/cloud clients: Streamable HTTP + OAuth 2.1

Cloud clients (claude.ai web/mobile, ChatGPT) connect to a **public
HTTPS URL** speaking **Streamable HTTP**. Capacities' own docs state
the canonical form: resource URL `https://api.capacities.io/mcp`,
transport "Streamable HTTP on `/mcp`", "Do not configure Server-Sent
Events (SSE)" [^11].

Authorization follows the MCP specification (revisions
2025-03-26 → 2025-06-18 → 2025-11-25) [^12][^13]:

- The MCP server is an **OAuth 2.1 resource server**: it verifies
  bearer tokens (`Authorization: Bearer …` on every request) and
  never issues them; an external authorization server (AS) issues
  tokens [^14].
- Discovery: a 401 challenge points to **Protected Resource
  Metadata** (RFC 9728, `/.well-known/oauth-protected-resource`),
  which names the AS, supported scopes and resource identifier; the
  client then fetches AS metadata (RFC 8414 / OIDC Discovery)
  [^12][^15].
- Flow: **Authorization Code with PKCE (S256, mandatory)**; clients
  send the MCP server URL as the `resource` parameter (RFC 8707)
  on authorization and token requests, and tokens are bound to that
  audience [^12][^16]. Refresh-token rotation and strict redirect
  matching are the expected baseline [^15].
- Client registration, two mechanisms:
  - **Dynamic Client Registration (DCR, RFC 7591)** — the client
    POSTs to the AS `registration_endpoint` and gets a `client_id`;
    the 2025-03-26/06-18 specs say clients/servers should support
    it because clients cannot know all servers in advance [^15][^17].
  - **Client ID Metadata Documents (CIMD)** — added in 2025-11-25:
    the `client_id` *is* an HTTPS URL (with path) to a JSON document
    the client controls; the AS fetches it, validates
    `client_id` matches the URL exactly, and validates redirect
    URIs against the document [^12][^18]. In the 2025-11-25 revision
    CIMD became the recommended first choice for no-prior-relationship
    clients and DCR dropped to MAY/back-compat [^19]. **Design
    consequence: support both, prefer CIMD when advertised**
    (`client_id_metadata_document_supported` in AS metadata).

Redirect URIs are client-specific and must be handled dynamically,
never one hardcoded callback [^20][^21]:

| Client | Redirect URI |
|---|---|
| claude.ai / Claude Desktop / mobile (cloud connector) | `https://claude.ai/api/mcp/auth_callback` [^20][^22] |
| Claude Code (local) | loopback `http://localhost:<port>/callback` (port varies) [^20][^22] |
| Claude Desktop via `mcp-remote` bridge | `http://localhost:<port>/oauth/callback` [^20] |
| ChatGPT | `https://chatgpt.com/connector_platform_oauth_redirect` if the AS supports issuer identification (RFC 9207 `iss` parameter), else per-connection `https://chatgpt.com/connector/oauth/{callback_id}` — copy the exact value shown in ChatGPT [^20][^21][^23] |

User flow on the cloud side is just: paste the server URL into
"Add custom connector" (claude.ai: Customize → Connectors → Add
custom connector [^22][^24]) or "Add custom MCP server" (ChatGPT:
Plugins → +, no Developer Mode needed any more [^25]), then approve
the browser sign-in/consent once. claude.ai also offers
"Use Claude's published identity" (CIMD), "Register automatically"
(DCR), or a user-registered OAuth client, plus optional static
request headers instead of OAuth [^24] — we design for the OAuth
paths and ignore header-auth for cloud (tokens-in-config is exactly
the footgun one-click should remove).

ChatGPT additionally expects refresh tokens (usually via
`offline_access`) or users re-sign-in when access expires [^25].

### 4.3 Precedent: Capacities (and peers)

Capacities runs a hosted remote MCP server at
`https://api.capacities.io/mcp` (Streamable HTTP) and documents
connecting existing AI apps by pasting that URL and completing the
OAuth flow [^26][^27]. For custom clients it requires OAuth 2.1 +
PKCE + **Dynamic Client Registration**, returning a refresh token so
the user need not sign in again [^27]. Its tools are permissioned
(`read` permission per tool shown in docs) and sign-in grants access
to "one space you choose" [^27]. Peer products show the same shape:
Aha! authenticates personal AI tools via DCR at connect time and
shared tools via a pre-registered "MCP OAuth application", with
review/revoke in settings [^28]; Priority Matrix documents the exact
per-client callback values in §4.2's table and a consent screen
listing "This app will be able to…" [^29].

Frostflake differs from all of these in one load-bearing way: there
is no hosted copy of the user's notes. Capacities can put the MCP
server next to the data; Frostflake must bring the MCP server to the
data — on the device — and bring a public URL to the server. That is
the whole problem §6 solves.

## 5. Path 1 — Local clients (ship first)

One settings panel, "AI access → this computer", listing detected
clients with Connect/Disconnect each. All entries are read-only and
folder-scoped by default; write access is a separate, later toggle.

### 5.1 Claude Desktop: generated `.mcpb` bundle

Frostflake *generates* a `.mcpb` (zip of `manifest.json` + the
`pkm-mcp` stdio server, or a launcher that invokes the installed
Frostflake) configured with the user's chosen scopes, and offers
"Download for Claude Desktop". Install is then the documented
double-click/drag flow [^1][^2]; Frostflake never touches Claude's
config for this path. The manifest declares the vault folder(s) the
user picked *in Frostflake* as user configuration, so Claude shows
human-readable permissions at install time [^3].

Constraints to respect:

- `.mcpb` is Claude-Desktop-only (macOS/Windows) [^4] — Linux users
  and other clients use §5.2.
- No directory listing is assumed (deprecated for standalone
  bundles [^1]); distribution is our download button + docs.
- Bundle must not embed secrets: scopes travel in manifest user
  config; the server binary is invoked with the on-device vault and
  keys. (If the bundle ever needs a credential, it goes through the
  manifest's user-configuration mechanism, never a baked-in token.)

### 5.2 Claude Code, Cursor, generic clients: config registration

For each known client Frostflake shows a preview diff of the exact
JSON it will write, then on confirm: backup (`<file>.bak.<timestamp>`,
in the same config dir), atomic write, and a Disconnect that removes
only our entry. Targets:

- Claude Code — prefer `claude mcp add --scope user` when the CLI is
  present (it owns `~/.claude.json` semantics [^5][^6]); fall back to
  writing the user-scope entry ourselves with preview. Project-scope
  `.mcp.json` is offered only as "copy snippet", never auto-written
  into arbitrary repos.
- Cursor — `~/.cursor/mcp.json`, `mcpServers` entry with
  `command`/`args` [^7][^8].
- Claude Desktop (manual fallback, e.g. Linux/unsupported bundle) —
  `claude_desktop_config.json` entry [^9][^10].
- Generic — "Copy stdio snippet" for any other MCP client:
  `{ "command": "<pkm-mcp path>", "args": ["<vault>", "--read-scope", …] }`.

Invocation form: prefer the *installed* Frostflake binary
(`frostflake mcp serve-stdio …` subcommand, to be added in the
implementation phase) so upgrades, keychain access and audit config
stay in one place; fall back to a standalone `pkm-mcp` path if the
user installed it separately. No code is written by this doc.

### 5.3 What the local path deliberately does not do

- No writing to a client's config without preview+backup.
- No tokens in config files for the stdio path (the process *is*
  the credential boundary; scopes are argv, enforced server-side).
- Loopback HTTP still exists (§3) for long-running agents on other
  hosts (e.g. Hermes on the NAS today) — unchanged, and listed in
  the same panel as "existing token clients" with revoke.

Deliverable of phase 1: a user on any OS reaches a working,
read-only Frostflake MCP in their local AI client in minutes,
installable and removable entirely from Frostflake settings.

## 6. Path 2 — Cloud clients via the relay

### 6.1 The constraint

claude.ai and ChatGPT run on the provider's servers and connect
*outbound to a public HTTPS URL* [^22][^25]. NAT/firewall makes the
user's device unreachable directly. Something must give the device a
public name and forward bytes to it — the planned relay
(`relay.frostflake.dev`), whose stated job is helping devices
connect while forwarding only E2E-encrypted traffic. The design
question is where TLS terminates.

### 6.2 Recommended: TLS pass-through, MCP + AS on the device

```
claude.ai / ChatGPT ──HTTPS──▶ relay.frostflake.dev (SNI route, bytes only)
                                       │  encrypted tunnel (device-initiated)
                                       ▼
                         user's device: pkm-mcp HTTP + device AS
                         (TLS terminates here; plaintext exists here only)
```

- The device holds a public hostname under the relay
  (`<random-or-chosen-handle>.relay.frostflake.dev`) and a TLS
  certificate for it requested by the device (ACME DNS-01 via a
  narrowly-scoped relay DNS token, or an operator-issued cert whose
  key never leaves the device). The relay routes by SNI/Host and
  forwards the raw TLS stream over the device's always-on tunnel
  connection. It learns: handle, timing, byte counts, SNI. It does
  **not** learn: tool names, queries, note content, tokens.
- `pkm-mcp` HTTP mode (§3) gains the resource-server role: verify
  OAuth access tokens (signature via AS JWKS, `aud` = the device's
  `/mcp` URL per RFC 8707 [^16], `exp`, scopes) *in addition to* the
  existing Host/Origin checks. Existing per-client token digests
  remain for non-OAuth loopback/LAN use.
- The **authorization server also runs on the device** (inside
  Frostflake), integrated with the consent UI (§7). It serves
  protected-resource metadata [^12], AS metadata advertising CIMD +
  DCR [^12][^18], `/authorize`, `/token`, `/register`, JWKS, and
  revocation. The relay forwards `/.well-known/*` exactly like
  `/mcp` — discovery must work from Anthropic/OpenAI infrastructure,
  which needs the URL public and the cert valid; pass-through gives
  both.

Feasibility notes / risks (honest):

- Per-device hostname + cert issuance is the main new machinery.
  It is also what makes the relay a dumb pipe: no `*.relay`
  wildcard cert on the server (that would force TLS termination at
  the relay). Wildcard convenience is the enemy here; see §6.4.
- Clients fetch CIMD documents from the *client's* HTTPS URL
  [^18] — no relay involvement needed for registration metadata.
- DCR on a public endpoint invites junk registrations; mitigated
  because registration alone grants nothing — a user consent in
  Frostflake is required before any token (§7), plus rate limits
  and a pending-clients queue in settings.
- Availability = device online. Sessions are in-memory today (§3);
  a cloud client's reconnect re-initializes. No store-and-forward
  of tool calls (that would park plaintext-adjacent requests on a
  server we don't control).

### 6.3 Alternative: authorization server at frostflake.dev

A central AS (stable issuer `https://frostflake.dev`, hosted consent
pages, hosted DCR/CIMD allowlists) with the MCP resource still on
the device. Device validates tokens via the central JWKS.

Trades: simpler issuer story and one hosted place to fix
client-compat bugs; but it creates a Frostflake account dependency,
concentrates metadata (who connected which AI client, when, with
what scopes — visible to the operator), breaks the self-hosted/
offline story unless the device can delegate issuance, and puts
consent phishing surface on our web domain. **Rejected as default.**
It remains a possible later opt-in ("managed sign-in") once the
device-AS flow proves itself; nothing in §6.2 precludes it.

### 6.4 Alternative: hosted "AI gateway" — sees plaintext, say so plainly

A frostflake.dev gateway that terminates TLS, calls the device (or
a synced copy), and speaks MCP to claude.ai/ChatGPT would read
every tool call and every result — i.e. note plaintext — in transit
on our servers. That contradicts the E2E promise ("servers store
ciphertext only"; here it would *process* plaintext). It is also a
regulatory/liability magnet disproportionate to the convenience.
**Not recommended; do not build in v1.** If ever revisited, it must
be a separate explicit opt-in with copy that says, in so many words:
"With gateway mode, Frostflake servers can read the notes your AI
reads." (See §8 for the honest-copy pattern.) We record it here so
the rejection is a decision, not an oversight.

### 6.5 Self-hosted variant (advanced users, same flow)

Everything in §6.2 works without our relay: the user points the
cloud client at `https://mcp.<their-domain>/mcp`, terminated by
their own reverse proxy in front of the device/LAN endpoint (§3's
Caddy shape is today's template). The device AS issues for that
issuer URL, or the user plugs their own IdP (device validates via
its JWKS [^14]). Frostflake settings offer "Use my own URL" with the
same consent/scopes machinery. This is the escape hatch that keeps
the default simple without locking anyone in.

## 7. OAuth design (device AS)

Endpoints (issuer = `https://<handle>.relay.frostflake.dev`):

- `GET /.well-known/oauth-protected-resource` (RFC 9728 [^12][^15])
  and the path-suffixed variant; 401 `WWW-Authenticate` carries
  `resource_metadata` [^15].
- AS metadata (RFC 8414/OIDC Discovery): authorization, token,
  registration, JWKS, revocation endpoints;
  `code_challenge_methods_supported: ["S256"]`;
  `client_id_metadata_document_supported: true` [^12][^19];
  `authorization_response_iss_parameter_supported: true` so
  ChatGPT uses its stable redirect URI [^23].
- `POST /register` (DCR, RFC 7591 [^17]): store client metadata;
  validate redirect URIs against a host allowlist pattern
  (`claude.ai`, `claude.com`, `chatgpt.com`, `openai.com`,
  loopback `localhost`/`127.0.0.1` any port [^20]) but persist the
  *exact* URIs presented and exact-match at `/authorize` [^20].
- CIMD: for URL-form `client_id`s, fetch, cache per HTTP headers,
  require exact `client_id`↔URL match and validate `redirect_uris`
  from the document [^18]. Prefer CIMD over DCR when both are
  offered, per the 2025-11-25 revision [^12][^19].
- `GET /authorize` → consent (§7.1) → code; `POST /token`:
  Authorization Code + PKCE S256 mandatory [^12][^16], `resource`
  required and echoed as token `aud` [^16][^21]; short-lived access
  tokens (proposal: 1 h), rotating refresh tokens
  (`offline_access` scope [^25]), refresh-family revocation on
  logout/revoke.
- Scopes (plain-language in consent, machine names in tokens):
  - `mcp:read` — search/read notes in chosen folders. **Default.**
  - `mcp:write` — create/edit via the existing batch-preview flow
    (server-enforced preview; a write token alone never applies a
    batch silently). Granted only via step-up: if a client asks
    mid-session, the 2025-11-25 incremental-scope-consent mechanism
    (`WWW-Authenticate` insufficient_scope [^12]) re-prompts in
    Frostflake before any write-scope token exists.
  - Folder restriction is *not* a scope string; it is bound to the
    grant on the device (as today [§3]) and enforced by `pkm-mcp`
    on every call regardless of token scopes.
- Revocation: RFC 7009 endpoint + instant local effect — the AS
  pushes the client to a device denylist checked per request;
  refresh family dies with it. Settings shows "Connected AI apps"
  with revoke per client and revoke-all.

### 7.1 Consent screen

Shown **in Frostflake**, never as a bare web page we don't control
the framing of:

```
Connect <Client name from its metadata> to Frostflake?
[logo]  claude.ai            (verified from client metadata ^18)

This app will be able to:
  • Read and search notes in: Projects, Journal      [mcp:read]
  • (off by default) Create/edit drafts via preview  [mcp:write]

The AI provider will receive the content of notes the
assistant reads. Access lasts until you revoke it.
Tokens expire; the app can reconnect while this device is online.

[ Allow read-only ]   [ Allow read + write ]   [ Deny ]
```

Flow mechanics: `/authorize` on the device stores a pending request
(short TTL, single-use) and redirects the browser to
`frostflake://oauth/approve?req=<id>`; approval in the app releases
the code through a local authenticated channel. Cross-device case
(user approves the browser prompt on their phone while Frostflake
is on the desktop): the pending request surfaces in Frostflake on
all the user's devices via the existing E2E mesh (request metadata
only — client name/scopes, no note content), and any device can
approve. MVP fallback if mesh-carried consent slips: a minimal
consent page served by the device AS itself (still under the
device's own TLS name, with the §8 copy and the exact handle shown)
— flagged as a phase-2 spike decision in §11.

### 7.2 When the device is offline

Cloud connectors will show connection errors and tool timeouts;
that is the honest behaviour. Frostflake settings say so up front:
"Frostflake must be awake and online for claude.ai/ChatGPT to reach
your notes. Nothing is queued or cached on our servers." Refresh
tokens survive device sleep; issued access tokens die by expiry;
pending consents expire. No wake-on-LAN, no polling hacks in v1.

## 8. Threat model and honest UI copy

Threats and where they are handled:

| Threat | Handling |
|---|---|
| AI provider (or anyone who compromises it) reads whatever the agent fetches | Intrinsic to MCP: disclosed in consent (§7.1, §8 copy); scoped folders + read-only default limit blast radius |
| Prompt injection via a malicious note → agent calls write tools | Write scope off unless granted; batch preview is server-side (§3); per-call audit |
| Over-broad grant (whole vault by accident) | Folder picker in Frostflake, never default-all; scopes bound to grant on device |
| Token theft at the AI provider | Short-lived, audience-bound (`aud` = this device's `/mcp`) tokens [^16]; rotation; revoke-all in settings |
| Rogue OAuth client self-registers (DCR) | Registration ≠ authorization; consent required; pending queue + rate limit (§6.2) |
| Open redirector via sloppy redirect policy | Exact-match against CIMD/DCR-registered URIs [^18][^20]; host-pattern allowlist only at registration |
| DNS rebinding / browser drive-by against loopback/LAN endpoint | Existing Host allowlist 421 + Origin 403 (§3), kept in relay mode |
| Relay operator / network observer | TLS pass-through (§6.2): sees handle, timing, sizes — not content or tokens |
| Malicious "Frostflake" consent page | Consent in the app (§7.1); device's own cert name shown; never ask for vault password on a web page |

Required copy (consent + settings, verbatim intent):

> "Your AI assistant can only read what you allow, and only while
> this device is online. But be clear-eyed: **whatever the assistant
> reads, the AI provider also sees** — that's how these tools work,
> for every app, not just Frostflake. Frostflake's servers never
> see your notes; the connection runs from your device. You can
> revoke access any time."

And on revocation: "Revoking stops new tokens immediately. The AI
app may keep content it already received in its own chat history —
Frostflake cannot recall that. Revocation does not delete the
provider's copies."

## 9. Audit and settings UX

Frostflake settings → "AI access" contains, in one place:

- Local clients (§5.1/§5.2) with install/disconnect and the exact
  config diff history (backups listed, restorable).
- Cloud connectors (§6–7): handle/URL with copy button, per-client
  rows (name, scopes+folders, granted at, last used, token expiry),
  Revoke / Revoke all, pending-consent queue.
- Existing token clients from §3 (loopback HTTP) — same rows, same
  revoke.
- Audit log viewer (from `PKM_AUDIT_LOG`): who called what tool,
  read vs write, when; export. No note bodies in the log UI beyond
  what the server already records.

## 10. Phasing

- **Phase 1 — local one-click (ships first, no relay needed).**
  §5 in full: `.mcpb` generation for Claude Desktop; preview/backup
  config registration for Claude Code/Cursor/generic stdio;
  settings panel with connected-clients + audit; `frostflake mcp`
  stdio entrypoint if the binary split requires it. Exit test: fresh
  machine, read-only connection to Claude Desktop + Claude Code +
  Cursor from Frostflake alone.
- **Phase 2 — cloud via relay (after TLS pass-through relay).**
  §6.2 + §7 device AS; tested against claude.ai custom connector
  [^24] and ChatGPT custom MCP server [^25] incl. both ChatGPT
  redirect forms [^23]. Cloud launches **read-only**; `mcp:write`
  behind step-up consent lands once preview UX is proven remotely.
- **Phase 3 — polish.** Native consent everywhere (retire web
  fallback if shipped); per-tool hints; Cursor marketplace / Claude
  plugin-directory submission if still applicable [^1]; evaluate
  optional central AS (§6.3) with real usage data; self-host docs
  (§6.5) promoted to first-class wizard.

## 11. Open questions for the user

1. **AS placement:** confirm device-AS default (§6.2/§6.3) — or do
   you want frostflake.dev AS from day one despite the metadata/
   account trade-offs?
2. **Relay TLS:** acceptable to build per-device hostnames + device
   certs (ACME DNS-01) for pass-through? Handle style: random
   unguessable (`ff-8f3k…`) vs user-chosen name (privacy/abuse
   trade-off)?
3. **Relay account model:** anonymous pairing (device enrolls with a
   one-time code) vs Frostflake account? Abuse/rate-limit story
   differs; anonymous is simpler, accounts are safer to operate.
4. **Phase-1 clients:** is Claude Desktop (`.mcpb`, mac/win) +
   Claude Code + Cursor the right first set? Linux has no Desktop
   extension path [^4] — config fallback acceptable?
5. **Writing other apps' configs:** OK to write
   `~/.cursor/mcp.json` etc. with preview+backup (§5.2), or
   download/snippet only? (Trust/annoyance trade-off.)
6. **Consent MVP:** web consent page on the device AS for phase 2
   launch, native-app consent as fast-follow (§7.1) — or hold cloud
   launch until native-only?
7. **Write scope at cloud launch:** read-only cloud first
   (recommended), or ship `mcp:write` with step-up consent in
   phase 2 from the start?
8. **Token lifetimes:** 1 h access / rotating refresh assumed
   (§7); ChatGPT warns re-login without refresh tokens [^25] —
   any constraint from the relay threat model?
9. **Directory presence:** pursue Cursor marketplace listing /
   Claude plugin directory later (§4.1 notes standalone `.mcpb`
   listings deprecated [^1]) — worth a phase-3 slot?
10. **Visible client name:** "Frostflake" vs "Frostflake (this
    device)" in connector pickers — the latter is more honest
    about where data lives; pick one.

## 12. References

[^1]: https://claude.com/docs/connectors/building/mcpb — MCPB bundles, one-click install, manifest, directory deprecation
[^2]: https://www.anthropic.com/engineering/desktop-extensions — Desktop Extensions launch post (user flow)
[^3]: https://www.anthropic.com/engineering/desktop-extensions#main-content — manifest permissions/configuration at install
[^4]: https://apprendre-ia.qdna.fr/en/claude/claude-desktop-extensions-mcp —_extensions app-only (macOS/Windows)_
[^5]: https://code.claude.com/docs/en/mcp-quickstart.md — `claude mcp add` scopes, `~/.claude.json`, `.mcp.json`
[^6]: https://www.scriptbyai.com/claude-code-mcp-setup — scope table (secondary)
[^7]: https://cursor.com/ja/help/customization/mcp — Cursor one-click "Add to Cursor", `mcp.json` locations (Cursor docs, JA mirror)
[^8]: https://dev.to/pluginstackai/how-to-add-an-mcp-server-to-cursor-mcpjson-examples-published-true-kcm — Cursor config details (secondary)
[^9]: https://www.casdoor.com/blog/add-mcp-server-to-claude — `claude_desktop_config.json` paths, remote = connector, redirect URIs (secondary)
[^10]: https://www.developersdigest.tech/mcp-servers/clients/claude-desktop — Claude Desktop transports/config (secondary)
[^11]: https://docs.capacities.io/developer/model-context-protocol — Capacities MCP URL/transport
[^12]: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization — MCP authorization spec (current)
[^13]: https://modelcontextprotocol.io/specification/2025-11-25/changelog.md — 2025-11-25 changes (CIMD, incremental consent, PRM)
[^14]: https://py.sdk.modelcontextprotocol.io/run/authorization — resource-server role, token verifier (SDK docs)
[^15]: https://medium.com/@yagmur.sahin/remote-mcp-in-the-real-world-oauth-2-1-9d149de6e475 — OAuth 2.1/PRM/DCR flow in practice (secondary)
[^16]: https://www.gingerlabs.ai/blog/mcp-oauth-pkce — PKCE mandatory, `resource` param, audience (secondary)
[^17]: https://www.permit.io/blog/oauth-on-mcp — spec history 2025-03-26/06-18, DCR rationale (secondary)
[^18]: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization#client-id-metadata-documents — CIMD requirements_
[^19]: https://www.claudemap.org/en/guides/mcp-authorization-oauth — 2025-11-25 registration priorities (secondary)
[^20]: https://casdoor.ai/blog/mcp-oauth-redirect-uris — per-client redirect URIs (Claude/ChatGPT/Code) (secondary)
[^21]: https://quickoauth.com/guides/claude-chatgpt-grok-differences — dynamic redirect validation pattern (secondary)
[^22]: https://www.casdoor.com/blog/add-mcp-server-to-claude — claude.ai custom connector flow + OAuth steps (secondary)
[^23]: https://www.casdoor.com/blog/connect-chatgpt-to-mcp-server — ChatGPT redirect forms, RFC 9207 `iss` (secondary)
[^24]: https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp — Claude Help Center: custom connectors (official)
[^25]: https://agentsfordevs.com/guides/chatgpt-mcp-connectors — ChatGPT plugins/custom server, refresh tokens (secondary)
[^26]: https://docs.capacities.io/reference/ai-chat-connectors — Capacities AI-chat connector setup (official)
[^27]: https://docs.capacities.io/developer/model-context-protocol#setup-your-own-mcp-client — Capacities OAuth 2.1/PKCE/DCR for custom clients (official)
[^28]: https://support.aha.io/aha-knowledge/integrations/mcp-server/remote-mcp-server-connection~7676636595010624228 — Aha! MCP OAuth/DCR + revoke (official)
[^29]: https://appfluence.com/help/article/connect-ai-assistant-mcp — per-client callbacks + consent copy (official vendor docs)
