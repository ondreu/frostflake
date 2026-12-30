# One-click MCP connection for Frostflake

Status: design — decisions of 2026-12-12 incorporated (§11); docs
only — no code in this change.
Superseded in part on 2026-12-30: connecting is one copied instruction, not
writes to config files from the app, and connected clients are listed and cut
off in Settings → AI ([AI workspace](ai-workspace.md#your-own-agents-december-30)).
Date: 2026-12-12 (decisions: user + coding session). Branch:
`iris/mcp-connect-design`.
Scope: how a user connects Frostflake to Claude and similar AI clients
in one click, locally and from cloud clients (claude.ai, ChatGPT),
without giving up the product promise: Frostflake is local-first and
end-to-end encrypted; notes are plaintext only on the user's devices;
servers store and forward ciphertext only.

External facts below cite their sources inline. Internal facts cite
this repo (`docs/mcp-http.md`, `crates/pkm-mcp/`).

## 1. Recommendation in one paragraph

Ship two paths behind one settings screen, "AI access":

1. **Local clients (ship first).** One click in Frostflake settings
   installs/registers the local `pkm-mcp` server for clients running
   on the same machine: a downloadable `.mcpb` desktop-extension
   bundle for Claude Desktop (double-click install), and one-click
   writes (with preview and backup) to the well-known config files
   of Claude Code, Cursor and generic MCP clients; a copyable
   snippet remains for advanced users. Folder-scoped, revocable
   from Frostflake; AI write access follows one setting with three
   modes (read-only / confirm-before-apply as the default for every
   AI function / undo-instead-of-confirm) — see §7.0.
2. **Cloud clients (after the relay).** claude.ai and ChatGPT cannot
   reach a local process; they need a public HTTPS MCP URL. The MCP
   endpoint — and its OAuth authorization server — run **on the
   user's device** and are reached **automatically** through the
   planned relay (`relay.frostflake.dev`, no relay setup for the
   user) as **TLS pass-through**: TLS terminates on the device under
   its own certificate, so the relay forwards encrypted bytes only
   and never sees tool calls or note content. Consent is served by
   the device AS in the cloud MVP (§7.1) with plain-language scopes
   and folders; every AI write is governed by the three-mode setting
   of §7.0, whose **default (confirm before apply)** applies to local
   and cloud connectors, the in-app chat, and remote agents alike. When the device is offline the
   connector simply fails to connect; nothing is queued and no
   plaintext is cached anywhere else. Connector name:
   "Frostflake – <device name>".

A hosted "AI gateway" at frostflake.dev that terminates TLS and
proxies tool calls would see everything the agent fetches. That is
stated plainly in section 6.4 and is **not** the recommended default.

## 2. Goals, non-goals, anti-goals

Goals:

- One click (or one confirm) from Frostflake settings to a working
  connection in Claude Desktop, Claude Code, Cursor, claude.ai and
  ChatGPT — the "Capacities-like" experience the user asked for.
- Folder-scoped access always; AI writes governed by the single
  three-mode setting (§7.0): read-only / confirm-before-apply
  (default for every AI function) / undo-instead-of-confirm.
- Plain-language consent, per-client revocation, and an audit trail.
- Self-hosting stays open: an advanced user can run the same device
  endpoint behind their own domain/reverse proxy or IdP.

Non-goals (this design):

- No hosted plaintext MCP server at frostflake.dev.
- No changes to sync/E2E cryptography; the relay and the later
  hosted sync server keep storing ciphertext only. (One explicit
  exception profiled in §6.6: an *opt-in* agent node on a
  user-controlled sync server — never the default, never silent.)
- No hosted authorization server in v1 (§11 decision 1): the AS
  runs on the user's device. Directory/marketplace listings are
  phase 3 (decision 9).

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
directory now means including the server in a plugin [^1]. (Directory
submission is phase 3, decision 9.)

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
clients with Connect/Disconnect each. All entries are folder-scoped;
AI write access follows the three-mode setting per connector (§7.0),
whose default is confirm-before-apply.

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

For each known client Frostflake shows a preview of the exact JSON
it will write; one click (decision 5 — the point is one click) then:
backup (`<file>.bak.<timestamp>`, in the same config dir), atomic
write, and a Disconnect that removes only our entry. A copyable
snippet of the same entry stays available for advanced users who
would rather paste it themselves. Targets:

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
  hosts (e.g. Hermes on the server host today) — unchanged, and listed in
  the same panel as "existing token clients" with revoke.

Deliverable of phase 1: a user on any OS reaches a working,
read-only Frostflake MCP in their local AI client in minutes — with
the §7.0 default, even an agent that tries to write only ever
produces a preview the user must confirm.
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

- The device holds a public hostname under the relay —
  `https://<random-unguessable-handle>.relay.frostflake.dev/mcp`
  (decision 2: random per-device handle, never user-chosen) — and a
  TLS certificate for it whose private key exists only on the
  device (§6.7). The relay routes by SNI/Host and forwards the raw
  TLS stream over the device's always-on tunnel connection. It
  learns: handle, IPs, timing, byte counts, SNI. (**Decision:** the
  relay is used *automatically* for cloud clients — no relay setup
  step for the user — as long as load is small; §6.7 shows it is,
  and §6.7 also lists the abuse limits and when "small load" would
  stop being true.)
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

- Per-device hostname + cert issuance is the main new machinery —
  solved in §6.7, modelled on Home Assistant Cloud [^30] and
  Tailscale Funnel [^31].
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

### 6.3 Alternative considered: authorization server at frostflake.dev — rejected (decision 1)

A central AS (stable issuer `https://frostflake.dev`, hosted consent
pages, hosted DCR/CIMD allowlists) with the MCP resource still on
the device. Device validates tokens via the central JWKS.

Trades: simpler issuer story and one hosted place to fix
client-compat bugs; but it creates a Frostflake account dependency,
concentrates metadata (who connected which AI client, when, with
what scopes — visible to the operator), breaks the self-hosted/
offline story unless the device can delegate issuance, and puts
consent phishing surface on our web domain. **Rejected (decision 1:
the AS runs on the device, default and only for now).** Nothing here
precludes revisiting it later with real usage data; revocation lists
and client metadata would then be re-homed deliberately, not by
drift.

### 6.4 Alternative considered: hosted "AI gateway" — sees plaintext, rejected

A frostflake.dev gateway that terminates TLS, calls the device (or
a synced copy), and speaks MCP to claude.ai/ChatGPT would read
every tool call and every result — i.e. note plaintext — in transit
on our servers. That contradicts the E2E promise ("servers store
ciphertext only"; here it would *process* plaintext). It is also a
regulatory/liability magnet disproportionate to the convenience.
**Not built.** If ever revisited, it must be a separate explicit
opt-in with copy that says, in so many words: "With gateway mode,
Frostflake servers can read the notes your AI reads." (See §8 for
the honest-copy pattern.) It is recorded here so the rejection is a
decision, not an oversight.

### 6.5 Self-hosted variant (advanced users, same flow)

Everything in §6.2 works without our relay: the user points the
cloud client at `https://mcp.<their-domain>/mcp`, terminated by
their own reverse proxy in front of the device/LAN endpoint (§3's
Caddy shape is today's template). The device AS issues for that
issuer URL, or the user plugs their own IdP (device validates via
its JWKS [^14]). Frostflake settings offer "Use my own URL" with the
same consent/scopes machinery. This is the escape hatch that keeps
the default simple without locking anyone in.

### 6.6 Agents and chats: dedicated chat tools, optional agent node

**Built December 22, 2026, with two changes to the text below.** Conversations
with an agent are in the vault and sync; only the in-app chat with a model
stays on the device. The runner (`crates/pkm-agents`) lives in the desktop app
and in `pkm-mcp --agents`, not in the zero-knowledge sync server. See
[ai-workspace.md](ai-workspace.md).

**Chats live in `.frostflake/chats/`** (device-local chat store) and
are exposed to agents through dedicated MCP chat tools —
`list_chats`, `read_chat`, `append_chat_reply` — never by listing
the dot-folder. Reason: MCP clients commonly refuse or skip
dot-folders when browsing a vault path, so a note-style tool over
`.frostflake/chats/` would be invisible to exactly the clients the
user connects. Dedicated tools keep chats out of the note tool
surface while staying inside the same scope/audit model:
`list/read` ride on `mcp:read`; `append_chat_reply` follows the
connector's three-mode write setting (§7.0) — in the default mode
appending an AI reply is a previewed write the user confirms, in
read-only mode the tool is absent, in undo mode it applies at once
with one-click undo. Chat writes are audited like note writes.

**Optional agent node on the sync server.** The sync-server binary
can optionally act as an agent node: an opt-in step in its setup
script, off by default, which states clearly before enabling —
what it is (a machine that can read decrypted vault content to
answer agents), why (so cloud clients can reach notes even when
the user's laptop is asleep; the device-AS design of §6.2/§7 still
governs *who may ask*, with grants replicated as ciphertext +
policy), and what it does (holds plaintext in memory/disk on that
one machine, serves `pkm-mcp` tools to authorized grantees only).
On that machine the E2E boundary moves: the operator of the node
can read the vault. This is the self-hosted analogue of §6.4 and
inherits its warning copy, in the setup script itself, before any
flag is written. The hosted/default sync server never does this.

### 6.7 The public relay in automatic mode: certificates, cost, abuse limits

**Decision:** the public relay is used **automatically** for cloud
clients — enabling cloud connection in Frostflake settings needs no
relay setup, no account (decision 3: anonymous pairing via a
one-time code) — *as long as load is small*. This section shows the
load is small, how the device gets its certificate, what the relay
still sees, and the limits that keep it that way.

**How the device gets its certificate (ACME DNS-01, relay answers
the challenge).** Frostflake's DNS for `*.relay.frostflake.dev`
points at the relay. When a device enrolls (anonymous one-time
pairing code, decision 3), the relay allocates it a random
unguessable handle (decision 2) and a device keypair on the device.
The device generates its own key and requests a Let's Encrypt
certificate for `<handle>.relay.frostflake.dev` via ACME DNS-01:
the device proves control of the name by a TXT record that the
frostflake.dev DNS server publishes on the device's behalf
(authorised by the pairing, scoped to that one name, short-lived).
The private key never leaves the device. The relay's frontends read
the SNI hostname from the TLS ClientHello and proxy the encrypted
TCP stream to the enrolled device over its outbound tunnel; TLS
terminates on the device. This is exactly the proven shape of two
shipping systems:

- **Home Assistant Cloud (Nabu Casa):** the local instance connects
  to Nabu Casa's proxy servers, which "operate at the TCP level,
  forwarding all encrypted data"; routing is "handled … by the
  Server Name Indication (SNI) extension during the TLS handshake";
  the local instance then decrypts with its Let's Encrypt
  certificate (provided when remote access is enabled) [^30][^32].
- **Tailscale Funnel:** frontends "look at the SNI name in the TLS
  ClientHello, and then proxy those encrypted TCP connections to
  your Tailscale node"; "Tailscale Funnel is not doing any TLS
  termination"; the certificate and key live on the node, generated
  and stored locally [^31], provisioned via ACME DNS-01 where
  Tailscale's control server creates the TXT record for `ts.net`
  [^33]. Tailscale states it never sees decrypted packets and that
  the node does TLS termination with automatically provisioned
  certificates [^31][^34].

No wildcard certificate exists on the relay; that is what keeps it a
dumb pipe.

**What the relay still sees.** Plainly: the SNI hostname (the random
handle — not secret, but linkable to the user by the operator and
by anyone who later learns the URL), source/destination IPs,
connection timing, and byte counts. It does **not** see: tool
names, prompts, note content, OAuth tokens, or the consent
decisions (those flow inside the device's TLS). Cloud clients
(Anthropic/OpenAI) necessarily see the tool results they request —
§8 copy covers that; the relay adds no reader.

**Abuse limits (so automatic stays cheap and safe).**

- Only enrolled handles route: unknown SNI → connection refused.
  No open proxy, no DNS wildcard answer for unregistered names.
- One handle per pairing; pairing rate-limited per source IP;
  handles revocable instantly (disable cloud access → relay drops
  the route).
- Per-handle bandwidth/concurrency caps shaped for MCP text (§
  estimates below are ~100× under them); bursts beyond cap get
  throttled/refused, never billed silently to us.
- "Automatic as long as load is small" exit criteria: if measured
  relay egress approaches the sync server's, or abuse forces
  per-user quotas/accounts, cloud-via-relay stops being silent and
  becomes an explicit, metered feature (decision revisited, copy in
  settings updated). No silent downgrade.

**Traffic estimate — MCP text is tiny next to sync.** Assumptions
(documented, deliberately ungenerous): an MCP session ≈ 20 tool
calls; request ≈ 1 KB, response ≈ 5 KB (search hits or one note
read) → ~120 KB/session. An active cloud user ≈ 5 sessions/day →
~0.6 MB/day ≈ **17 GB/month per 1,000 fully-active users** (and
~3 GB/month at a realistic 20 % who ever connect a cloud client).
At typical egress prices (€0.05–0.09/GB class) that is **≈ €1–2 per
1,000 users per month** — noise next to sync: a 100 MB vault with
just 1 % daily churn already moves ~1 MB/user/day (≈ 30 GB/month
per 1,000 users), and the *initial* sync of that vault is 100 MB
one-off per user (~100 GB per 1,000 new users). MCP relay traffic
is roughly **two orders of magnitude below** the sync traffic we
already budget for, and it is pure pass-through (no storage, no
compute beyond TCP forwarding). Cost is not a reason to gate,
meter, or add accounts to the relay.

**One-sentence tooltip (settings, next to the relay URL):**

> "Your notes stay encrypted until they reach your device — our
> relay only forwards the sealed connection, like a sealed envelope
> through a post office that can't read it."

## 7. OAuth design (device AS)

### 7.0 AI write access: one setting, three modes (decision 7, updated 2026-12-12)

**Updated December 22, 2026 (user):** the in-app chat offers Read only, Ask
first (default) and Write at once, as one part of "How much it asks".

AI write access is **one setting with three modes**, applied per
connector (MCP clients, cloud connectors, remote agents) and also
used by the in-app chat. It replaces any earlier "read-only by
default with step-up write" wording: **confirm-before-apply is the
default for every AI function** — local MCP connectors, cloud MCP
connectors, in-app chat, remote agents.

| Mode | Behaviour |
|---|---|
| **1. Read-only** | Write tools are not offered at all (`edit_note`/`apply_batch` absent, as today for read-only clients [§3]); chat reply-append is likewise unavailable to that connector. The AI can search/read within its folders. |
| **2. Confirm before apply (DEFAULT)** | Every write is shown as a preview — the server-enforced batch preview (§3) — and applied **only after the user confirms**. The agent holds no power to apply silently; a write token alone never applies a batch. |
| **3. Undo instead of confirm** | Writes apply at once; each applied write is listed (audit log / version history) with **one-click undo** (§7.0 undo guarantees). For users who trust a connector and hate friction — per connector, never global-default. |

**Where the user changes it.** Settings → AI access → per-connector
row: a three-way segmented control (Read-only · Confirm · Undo)
next to the folder picker and Revoke, effective immediately, no
reconnect needed by the client. A **global default** sits at the top
of the same panel ("New AI connections start as: …") and seeds every
new connector, the in-app chat profile and remote-agent profiles;
it ships as *Confirm before apply*. Per-connector overrides keys off
the connector, and undo-mode is additionally flagged in settings
with its own plain-language warning ("This connector can change
notes immediately; it relies on undo, not on your approval.").

**How confirmation reaches the user (cloud client writes while the
user is on another device).** The write first becomes a pending
preview on the *serving device* (the one that terminates TLS,
§6.2). That device:

1. Publishes a ciphertext confirmation card through sync (pending
   preview id, connector name, target notes, diff summary — no note
   bodies beyond the diff, still E2E) to all the user's devices.
2. Shows a live notification with Confirm / Reject on every online
   device; the first answer wins, the card resolves everywhere.
3. Returns to the waiting AI client, in the tool result, a clear
   structured outcome: `{"status": "waiting_for_confirmation",
   "preview_id": "…", "message": "The user must confirm this change
   in Frostflake. It has not been applied."}` — the agent can say
   exactly that to the user in chat, then either stop or (if the
   client supports querying) poll the preview status; it never
   receives a silent success.
4. **Expires** unconfirmed previews after a bounded window
   (proposal: 24 h, shown in the card): an expired preview is
   discarded, marked expired in the audit log, and a later client
   query answers `expired` — never applied late by accident.

If the user is on the serving device itself, the same card appears
inline (in-app chat) or as a notification (MCP clients). If no
device is online to confirm, the preview simply expires (point 4) —
nothing queues beyond the pending card, and nothing is applied
behind the user's back.

**Undo guarantees (mode 3).** Undo is a restore, not a guess:

- **Byte-exact.** Undo restores the exact previous version bytes of
  every note the write touched (from version history / audit
  record), verified by hash on restore — the note returns to its
  precise pre-write contents, not a semantic merge.
- **Refused, never silent, on conflict.** If the note changed since
  the write (user edit, another connector, sync), undo is refused
  with a clear message naming the note and what changed since; the
  user then chooses manually (keep current, restore anyway as a new
  version, or diff). No silent overwrite, no silent partial undo.
- **Audited both ways.** Applied write and undo are separate audit
  entries linked by id; the settings history shows
  "applied → undone" state per write, so undo is itself reviewable.
- Undo restores notes only; it cannot un-read what the AI already
  saw (same honesty rule as revocation, §8).

### 7.1 OAuth endpoints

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
  required and echoed as token `aud` [^16][^21]; access tokens live
  **1 h** (decision 8), rotating refresh tokens
  (`offline_access` scope [^25]), refresh-family revocation on
  logout/revoke.
- Scopes (plain-language in consent, machine names in tokens):
  - `mcp:read` — search/read notes in chosen folders. **Default.**
  - `mcp:write` — create/edit via the existing batch-preview flow.
    The token carries the permission; *how* a write lands is the
    three-mode setting of §7.0, not the scope string: in the
    default mode every write is shown as a server-enforced preview
    and applied only after the user confirms; read-only mode
    removes the write tools entirely; undo mode applies at once
    with one-click undo. Changing mode is a settings act (§7.0),
    never a token request — a client asking for more gets the
    incremental-scope-consent flow [^12] pointing at that setting,
    not a silent upgrade.
  - Folder restriction is *not* a scope string; it is bound to the
    grant on the device (as today [§3]) and enforced by `pkm-mcp`
    on every call regardless of token scopes.
- Revocation: RFC 7009 endpoint + instant local effect — the AS
  pushes the client to a device denylist checked per request;
  refresh family dies with it. Settings shows "Connected AI apps"
  with revoke per client and revoke-all.

### 7.2 Consent screen

**Cloud MVP (decision 6):** consent is a web page **served by the
device AS itself**, under the device's own TLS name
(`https://<handle>.relay.frostflake.dev/authorize`), carrying the
§8 copy and the exact hostname the user is trusting. Native in-app
consent (below) is a fast-follow, not a launch blocker. The page
never asks for a vault password — device identity is proven by the
TLS name and the pending-request code shown in Frostflake settings,
which the user compares before approving.

Native flow (phase 2+ polish): `/authorize` on the device stores a
pending request (short TTL, single-use) and redirects the browser to
`frostflake://oauth/approve?req=<id>`; approval in the app releases
the code through a local authenticated channel. Cross-device case
(user approves the browser prompt on their phone while Frostflake
is on the desktop): the pending request surfaces in Frostflake on
all the user's devices via the existing E2E mesh (request metadata
only — client name/scopes, no note content), and any device can
approve. The web MVP above covers the single-device case; mesh-
carried approving is the native track's job.

Mock below (identical copy in web and native):

```
Connect <Client name from its metadata> to Frostflake – <device name>?
[logo]  claude.ai            (verified from client metadata ^18)

This app will be able to:
  • Read and search notes in: Projects, Journal      [mcp:read]
  • Write, per your "AI write access" setting          [mcp:write]
    (default: every change waits for your confirmation)

The AI provider will receive the content of notes the
assistant reads. Changes wait for your confirmation unless
you chose "undo instead of confirm" for this connector.
Access lasts until you revoke it.
Tokens expire; the app can reconnect while this device is online.

[ Allow ]   [ Deny ]
```

### 7.3 When the device is offline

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
| AI provider (or anyone who compromises it) reads whatever the agent fetches | Intrinsic to MCP: disclosed in consent (§7.2, §8 copy); folder scopes + confirm-before-apply default (§7.0) limit blast radius |
| Prompt injection via a malicious note → agent calls write tools | Default mode turns every such write into a preview the user must confirm (§7.0); read-only mode removes write tools; undo mode is audited and byte-exactly reversible unless the note changed since (then undo refuses loudly) |
| Over-broad grant (whole vault by accident) | Folder picker in Frostflake, never default-all; scopes bound to grant on device |
| Token theft at the AI provider | Short-lived, audience-bound (`aud` = this device's `/mcp`) tokens [^16]; rotation; revoke-all in settings |
| Rogue OAuth client self-registers (DCR) | Registration ≠ authorization; consent required; pending queue + rate limit (§6.2) |
| Open redirector via sloppy redirect policy | Exact-match against CIMD/DCR-registered URIs [^18][^20]; host-pattern allowlist only at registration |
| DNS rebinding / browser drive-by against loopback/LAN endpoint | Existing Host allowlist 421 + Origin 403 (§3), kept in relay mode |
| Relay operator / network observer | TLS pass-through (§6.2/§6.7): sees SNI handle, IPs, timing, sizes — not content or tokens |
| Malicious "Frostflake" consent page | Device AS serves consent under the device's own certificate name (§7.2); never ask for vault password on a web page; verify the handle shown in settings/native consent |
| Agent node on sync server (§6.6) | Opt-in setup step with explicit what/why/what-it-does copy; that machine holds plaintext by design; hosted default never runs it |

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
- Cloud connectors (§6–7): "Frostflake – <device name>"
  handle/URL with copy button and the one-sentence relay tooltip
  (§6.7); automatic relay, no account (decisions 3, 10);
  per-client rows (name, scopes+folders, write mode §7.0, granted
  at, last used, token expiry), Revoke / Revoke all,
  pending-consent queue, pending write confirmations (§7.0).
- Existing token clients from §3 (loopback HTTP) — same rows, same
  revoke.
- Audit log viewer (from `PKM_AUDIT_LOG`): who called what tool,
  read vs write, when; export. No note bodies in the log UI beyond
  what the server already records.

## 10. Phasing

- **Phase 1 — local one-click (ships first, no relay needed).**
  §5 in full for Claude Desktop (`.mcpb`), Claude Code and Cursor
  (decision 4): one-click config writes with preview and backup
  (decision 5), snippet fallback; settings panel with
  connected-clients + audit; `frostflake mcp` stdio entrypoint if
  the binary split requires it. Linux uses the config fallback
  (decision 4). Exit test: fresh machine, read-only connection to
  all three clients from Frostflake alone.
- **Phase 2 — cloud via automatic relay.** TLS pass-through relay
  with per-device handles + ACME DNS-01 certs (§6.7); §6.2 + §7
  device AS (the only AS, decision 1); web consent on the device AS
  (decision 6); tested against claude.ai custom connector [^24]
  and ChatGPT custom MCP server [^25] incl. both ChatGPT redirect
  forms [^23]. All three write modes (§7.0) ship with cloud:
  confirm-before-apply is the default everywhere; undo mode is
  per-connector opt-in.
- **Phase 3 — polish and presence.** Native in-app consent
  everywhere (retire web consent); per-tool hints; directory/
  marketplace listings — Cursor marketplace, Claude plugin
  directory (decision 9; standalone `.mcpb` listings deprecated
  [^1]); self-host docs (§6.5) promoted to a first-class wizard;
  agent-node setup step (§6.6) hardened with its warning copy.

## 11. Decisions (2026-12-12: user + coding session)

1. **Authorization server on the device** — default and only for
   now (§6.3 central AS rejected).
2. **Random unguessable per-device handle** on the relay; TLS ends
   on the device under its own certificate (§6.2, §6.7).
3. **Relay pairing anonymous via one-time code** — no account
   (§6.7).
4. **Phase 1 clients:** Claude Desktop (`.mcpb`), Claude Code,
   Cursor; Linux config fallback accepted (§5, §10).
5. **One click writes the client's config** with preview and
   backup — the point is one click; a copyable snippet stays
   available for advanced users (§5.2).
6. **Cloud MVP consent: web page served by the device AS**;
   native in-app consent later (decision 6, §7.1).
7. **AI write access: one setting, three modes** (updated
   2026-12-12; supersedes the earlier "read-only default with
   step-up write"): (1) read-only, (2) confirm before apply —
   **the default for every AI function** (local/cloud MCP
   connectors, in-app chat, remote agents), (3) undo instead of
   confirm. Per connector in AI access settings, plus a global
   default; pending confirmations reach the user on any device
   via sync notifications and expire; undo is byte-exact or
   refused with a clear message (§7.0).
8. **1 h access tokens, rotating refresh** — accepted (§7).
9. **Directory/marketplace listings: phase 3** (§10).
10. **Connector name: "Frostflake – <device name>"** (§1, §7.2,
    §9).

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
[^30]: https://support.nabucasa.com/hc/en-us/articles/25619268678557-Remote-UI-Deep-dive — Nabu Casa Remote UI: TCP-level proxy, SNI routing, local TLS decryption (official)
[^31]: https://tailscale.com/docs/features/tailscale-funnel.md — Tailscale Funnel: relay forwards encrypted traffic, node terminates TLS (official)
[^32]: https://support.nabucasa.com/hc/en-us/articles/26469707849629-About-Home-Assistant-remote-access — Home Assistant remote access overview (official)
[^33]: https://tailscale.com/docs/features/https-certificates — ACME DNS-01 cert provisioning, key stays on node (official)
[^34]: https://tailscale.com/blog/tailscale-funnel-beta — Funnel: "we never see decrypted packets", node does TLS termination (official)
