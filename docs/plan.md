# LocalChat — Project Plan + Prompts for Antigravity

## 0. Recommended stack (decide before the first prompt)

For a solo project where you handle review + design yourself:

- **Frontend**: Next.js (React) + Tailwind CSS — easy to style, good streaming support
- **Backend**: Either inside Next.js (API routes), or a separate Node/Express backend if you want more decoupling
- **Local runtime**: Ollama (REST API at `http://localhost:11434`)
- **Conversations DB**: SQLite (lightweight, local, zero config) via Prisma or better-sqlite3
- **Markdown/code rendering**: `react-markdown` + `shiki` or `highlight.js`

You can paste this section directly into your initialization prompt to lock in the technical choices from the start — otherwise the agent will choose for you, and you risk inconsistencies later.

---

## 1. Pages/screens to design

Count **8 screens/states** in total (some are just variants of the same screen):

| # | Screen | Description |
|---|--------|-------------|
| 1 | **Runtime detection** | Loading screen "Checking local AI runtime..." → success or error |
| 2 | **Model selection** | List of detected models (qwen3:14b, etc.), selection + "Select model" button |
| 3 | **Error / runtime not detected** | State when Ollama isn't found — clear message + instructions |
| 4 | **Main chat interface** | Sidebar with conversations + chat area + input — the central screen of the app |
| 5 | **Empty state (new conversation)** | When no conversation is open yet |
| 6 | **Conversations sidebar** | Grouped by date (Today / Yesterday…), with rename/delete on hover |
| 7 | **Configuration panel** | System prompt + model parameters (temperature, top-p, max tokens, context length) — usually a modal or drawer, not a separate page |
| 8 | **Model selector (inside chat)** | Dropdown at the top of the chat to switch models mid-session |

Optional for later (advanced features):
- File/project upload screen (for RAG)
- Search history within documents

**Design tip**: start with screens 1, 2, 4, 6 — these are the only ones essential for a working MVP. Screens 3, 7, 8 can be states/variants of the same component rather than separate pages.

---

## 2. Initialization prompt (give this to Antigravity first)

```
I want to build LocalChat, a web chat app for LLMs installed locally via
Ollama (like ChatGPT but fully local).

STACK:
- Frontend: Next.js (App Router) + TypeScript + Tailwind CSS
- Backend: Next.js API routes
- Database: SQLite via Prisma (to store conversations and messages)
- AI runtime: Ollama, accessed via its local REST API (http://localhost:11434)

GOAL FOR THIS STEP (initialization only, no advanced features yet):
1. Initialize a cleanly structured Next.js + TypeScript + Tailwind project
2. Set up Prisma with a minimal schema: Conversation (id, title, createdAt)
   and Message (id, conversationId, role, content, createdAt)
3. Create an API route `/api/models` that calls `GET http://localhost:11434/api/tags`
   and returns the list of available models as JSON
4. Create a clear folder structure: /app, /components, /lib, /prisma
5. Add a README explaining how to run the project locally (with Ollama running)

DO NOT build the full chat interface, streaming, or conversation management yet —
that will happen in the following prompts, one at a time.

Give me the final project structure and briefly explain each important file
you created.
```

Why this prompt works: it locks in the stack (stops the agent from improvising), limits the scope to "just initialization," and asks for an explanation of the structure — useful since you're the one reviewing the code.

---

## 3. Prompts to use next, in order

Do them one at a time, test after each prompt, and only move to the next once the previous one works. This is what lets you actually review the code at each step instead of getting one unreadable dump at the end.

### Prompt 2 — Model discovery + verification
```
Build the app's startup screen:
1. On load, call /api/models to detect if Ollama is running and list available models
2. Show a loading state "Checking local AI runtime...", then either:
   - the list of models with selection (radio/clickable list)
   - a clear error message if Ollama isn't reachable, with a "Retry" button
3. Create an API route /api/models/verify that checks a given model actually
   exists before starting a session
4. Once a model is selected and verified, redirect to the chat interface
   (even empty for now)

Keep components separate and reusable (ModelList, RuntimeStatus, etc.)
```

### Prompt 3 — Chat interface + streaming
```
Build the main chat interface:
1. Layout with a sidebar on the left (empty for now, conversations come next)
   and the chat area on the right
2. Input at the bottom to write a message, send button
3. API route /api/chat that sends the message to the selected model via
   the Ollama API (/api/generate or /api/chat) in streaming mode
4. The frontend must display the response progressively as it arrives
   (token by token), not all at once at the end
5. Add a "Stop" button to interrupt generation in progress

Use Server-Sent Events or native streaming fetch, not polling.
```

### Prompt 4 — Markdown and code
```
Add Markdown rendering for chat responses:
1. Use react-markdown to display formatted text (headings, lists, bold, etc.)
2. Add syntax highlighting for code using shiki or highlight.js
3. Add a "Copy" button on every code block
4. Make sure progressive (streaming) rendering doesn't break Markdown while
   text is arriving bit by bit
```

### Prompt 5 — Conversation management
```
Add full conversation management:
1. Every sent/received message is saved to the database (Prisma), linked to
   a conversation
2. The sidebar shows conversations grouped by date (Today, Yesterday,
   older), sorted by last activity
3. Actions: New conversation, Rename, Delete (with confirmation)
4. Clicking a conversation in the sidebar reloads its full history
5. The conversation title should auto-generate from the first message if
   the user hasn't renamed it
```

### Prompt 6 — Regenerate / retry
```
Add these robustness features to the chat:
1. "Regenerate" button on the assistant's last response
2. Automatic or manual retry if a request to Ollama fails
3. Clear error handling if the model crashes mid-generation
   (inline error message, no app crash)
```

### Prompt 7 — Configuration (system prompt + parameters)
```
Add a configuration panel accessible from the chat:
1. Field to set a custom system prompt per conversation
2. Sliders/inputs for temperature, top-p, max tokens, context length
3. These parameters must be sent to Ollama during generation
4. Save the parameters per conversation (not just in volatile memory)
```

### Prompt 8 — Model selector inside the chat
```
Add a dropdown at the top of the chat interface to switch models mid-session
(verify availability before using it, same as in step 2).
```

### Advanced prompts (only once you have a stable MVP)
```
[Local files] Add the ability to attach files or a project folder to a
conversation, and let the model take their content into account when
answering (simple reading, no RAG yet).
```
```
[RAG] Build a local RAG pipeline: text extraction, chunking, embeddings
(via a local model or a library like sentence-transformers on the Python
side), local vector storage (e.g. sqlite-vss or chromadb), and semantic
search injected into the prompt before generation.
```
```
[Tool calling] Add a controlled tool-calling system: calculator, search
within project files, web search — with a clear UI showing the user which
tool was called and why.
```

---

## 4. General advice for working with Antigravity on this project

- **One prompt = one feature.** Never mix two steps from the list above in a single prompt — you lose the ability to properly review the diff.
- **Always ask for a summary of the modified files** at the end of each prompt, to focus your review.
- **Test after each step** with Ollama actually running locally — don't just eyeball it visually.
- **Lock in technical decisions in the initialization prompt** (stack, folder structure): the earlier this is specified, the less the agent improvises later, and the fewer inconsistencies you'll have to fix.
- Keep this file as a reference and check off prompts as you go.