# Locally

**Privacy-first local AI workspace — streaming chat and an agentic IDE running entirely on your own hardware.**

Zero cloud calls, zero telemetry, zero API keys required. **Locally** connects to your local LLM runtimes (`Ollama`, `LM Studio`, `llama.cpp`, `GPT4All`, `text-generation-webui`, or any OpenAI-compatible local endpoint) and gives you two integrated workspaces behind one shared **Core**:

- **Locally Chat (`/chat`)** — Fast streaming conversations with collapsible `<think>` reasoning, live `tok/s` & time-to-first-token telemetry, context usage meter, message branching on edit, model switching, command palette (`Ctrl+K` / `⌘K`), and local SQLite history.
- **Locally IDE (`/ide`)** — An agentic code workspace for any local folder featuring a Monaco editor with custom theme & bracket colorization, real `tsc` + ESLint diagnostics, integrated `xterm.js` + `node-pty` terminal, auto-detected live app preview, Mission Control task cards, diff review, and one-click checkpoints.
- **Models & Runtimes (`/models`)** — Auto-discovers installed local models with size, quantization, context length, and tool-calling capability checks, plus a **Model Doctor** that scans your hardware, recommends models that fit, and pulls them in one click.

---

## Key Capabilities

### Conversational AI (`/chat`)
- **Multi-runtime auto-discovery** across local inference servers with real online/offline status.
- **Live hardware telemetry**: tokens/sec, time to first token (TTFT), elapsed time, and real context-window usage.
- **Reasoning support**: dedicated Thinking toggle and collapsible thought blocks.
- **Conversation management**: search, rename, pin, delete, message edit with branching, and "Retry with another model".
- **Per-conversation settings**: system prompt, temperature, top-p, max tokens, context length, and presets (`Precise`, `Balanced`, `Creative`).

### Agentic IDE (`/ide`)
- **Workspace Explorer & Git**: browse or create local folders, file tree with extension icons and live agent touch pulse, workspace search, and git status/diffs.
- **Monaco Editor**: multi-tab editing with modified indicators, breadcrumbs, split view, minimap, and clickable `tsc --noEmit` + ESLint diagnostics in the **Problems** panel.
- **Local Agent (`Ask` / `Plan` / `Agent`)**: native tool calling (`list`, `read`, `search`, `edit`, `create`, `delete`, `run_command`, `open_preview`), expandable step timeline, distinct thought/tool/approval cards, and starter tasks.
- **Live Preview**: auto-detects `Next.js`, `Vite`, `Static`, and custom dev servers on a free local port with HTTP readiness polling and console/server error capture.
- **Safety First**: bound to `127.0.0.1` with session token & Origin/Host checks, symlink-jailed file tools, explicit command approval cards, and pre-task checkpoints with one-click undo.

---

## Tech Stack

- **Framework:** Next.js 16 (App Router, TypeScript)
- **Styling & Motion:** Tailwind CSS v4, Motion, Geist & Geist Mono
- **Database:** SQLite via Prisma ORM
- **Editor & Terminal:** `@monaco-editor/react`, `xterm.js`, `node-pty` sidecar
- **Verification:** Playwright, Vitest, ESLint

---

## Getting Started

1. **Start a local LLM runtime**
   Install [Ollama](https://ollama.com) (or LM Studio / llama.cpp) and pull a model:
   ```bash
   ollama run qwen3:14b
   ```

2. **Clone the repository**
   ```bash
   git clone https://github.com/habib-allahboukhtache-1/locally.git
   cd locally
   ```

3. **Install dependencies**
   ```bash
   npm install
   ```

4. **Initialize the SQLite database**
   ```bash
   npx prisma db push
   npx prisma generate
   ```

5. **Run the app (and IDE sidecar for terminal/preview)**
   In one terminal, start the Next.js server:
   ```bash
   npm run dev
   ```
   In a second terminal (required for the integrated IDE terminal and live preview server):
   ```bash
   npm run ide:sidecar
   ```
   Open `http://localhost:3000` in your browser.

---

## Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start the Next.js development server |
| `npm run ide:sidecar` | Start the local `127.0.0.1` terminal & preview sidecar (`server/ide-sidecar.mjs`) |
| `npm run build` | Build the production Next.js bundle |
| `npm run start` | Run the production Next.js server |
| `npm run lint` | Run ESLint across the codebase |
| `npm run typecheck` | Generate Next route types and run `tsc --noEmit` (required on a fresh clone before `tsc`) |
| `npm run db:push` | Sync the SQLite database schema (`prisma db push`) |
| `npm run db:generate` | Regenerate the Prisma client (`prisma generate`) |
| `npm test` | Run the Vitest suite in watch mode |
| `npm run test:ci` | Run the Vitest suite once (CI-friendly) |
| `npm run mcp:build` | Compile the MCP server to `dist-mcp/` |
| `npm run mcp:server` | Run the MCP server on stdio (for MCP clients) |

### Testing

The Vitest suite runs against a real (throwaway) Prisma/SQLite database, so prepare it first — on a fresh clone, tests fail with "table does not exist" until the schema is pushed:

```bash
npm run db:generate
npm run db:push
npm run test:ci
```

CI (`.github/workflows/ci.yml`) runs exactly this sequence plus lint, typecheck, and a production build on every push and pull request.

---

## Conversation export/import

Conversations can be backed up, moved between machines, and shared:

- **Export JSON** — download button on each sidebar conversation (re-importable, format `locally-conversation-export` v1: config + ordered messages with timestamps)
- **Export Markdown** — Export button in the chat header (human-readable transcript with role sections)
- **Import JSON** — Import conversation button in the sidebar footer; picking a file creates a **new** conversation with fresh IDs (originals are never modified) and opens it

Direct API equivalents:

```bash
curl -OJ "http://localhost:3000/api/conversations/<id>/export?format=json"
curl -OJ "http://localhost:3000/api/conversations/<id>/export?format=markdown"
curl -X POST http://localhost:3000/api/conversations/import \
  -H "Content-Type: application/json" -d @conversation.json
```

Imports are validated server-side: roles must be `user|assistant|system|info`, at most 5,000
messages / 200k chars per message / 10M chars total, `maxTokens ≤ contextLength`, and config
values are clamped like normal conversation creation.

---

## Model Doctor

The **Model Doctor** section on `/models` scans your machine and tells you which Ollama models will actually run well:

- **Hardware scan** — CPU model/cores, system RAM (total + free), and GPU via `nvidia-smi` (NVIDIA VRAM) or Apple Silicon unified memory.
- **Honest fit tiers** — estimated from each model's quantized download size against effective memory: **Fits comfortably** (≤ 60%), **Tight fit** (≤ 90%), or **Too large**. Installed models and the best comfortable pick are flagged.
- **One-click pull** — start a pull directly from a recommendation card and watch live progress; oversized models and offline Ollama are disabled with a clear reason.

```bash
curl http://localhost:3000/api/models/doctor
curl -X POST http://localhost:3000/api/models/pull \
  -H "Content-Type: application/json" -d '{"model":"llama3.2:3b"}'
```

Pull requests are restricted to valid Ollama model names (no flags, paths, or shell
metacharacters) and stream `application/x-ndjson` progress events. If Ollama is offline the
doctor still returns hardware-based recommendations.

---

## MCP server

Locally ships a [Model Context Protocol](https://modelcontextprotocol.io) server so external
agents (Claude Desktop, Cursor, VS Code, …) can read your registered workspaces through the
same guarded tools the in-app agent uses.

Build and run (stdio transport — the client spawns the process):

```bash
npm run mcp:build   # compiles mcp/server.ts to dist-mcp/
npm run mcp:server  # or point your MCP client at this command
```

Client configuration (Claude Desktop `claude_desktop_config.json`, Cursor, VS Code — same shape):

```json
{
  "mcpServers": {
    "locally": {
      "command": "node",
      "args": ["/absolute/path/to/locally/dist-mcp/mcp/server.js"]
    }
  }
}
```

Tools (v1 is **read-only** — mutating tools like edits, commands, and checkpoint restore are
intentionally not exposed):

| Tool | What it does |
| --- | --- |
| `list_workspaces` | Lists registered IDE workspaces (id, name, root path) |
| `list_files` | Lists a directory inside a workspace (dependencies/VCS folders excluded) |
| `read_file` | Reads a text file with line numbers + optional range (binary/oversized refused) |
| `search_files` | Case-insensitive text search across workspace files |
| `workspace_summary` | File counts, top extensions, and project markers |

Security model: the server runs as a local stdio subprocess of your MCP client (same OS user,
no network surface, no session token). Every path still passes through the `fsGuard` workspace
jail — `..` traversal and symlink escapes are rejected before any file I/O. Workspace selection:
pass `workspaceId` from `list_workspaces`, or set `LOCALCHAT_MCP_WORKSPACE_ID`, or
`LOCALCHAT_WORKSPACE_ROOT` to point at a folder directly; with exactly one registered workspace
it is selected automatically. The database must exist first (`npm run db:push`).

---

## Architecture

```text
Browser (Home / Chat / IDE)
  ├── Next.js App Router & API Routes (127.0.0.1)
  │     ├── Provider Adapters ──► Local LLM Runtimes (Ollama / OpenAI-compatible)
  │     ├── Prisma ORM ─────────► SQLite (Conversations, Workspaces, Tasks, Checkpoints)
  │     └── Agent Runner ───────► Sandboxed File Tools, Diagnostics (tsc/ESLint), Checkpoints
  └── IDE Sidecar (127.0.0.1:3098)
        ├── node-pty WebSocket ─► Integrated Terminal (xterm.js)
        └── Preview Manager ────► Auto-detected Dev Server + Playwright Checks
```
