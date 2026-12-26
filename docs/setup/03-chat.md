# 3. Chat, settings, workspaces and llama-server

This chapter covers the **Chat** tab. You can chat with a local server or an online provider with your own key:

- **Ollama** is found automatically (default `http://127.0.0.1:11434`).
- **llama.cpp, LM Studio, Jan or vLLM** use an OpenAI-compatible server URL.
- **OpenRouter, FreeLLMAPI, Claude and OpenAI** need an API key saved in the **Online** tab. Press **Use in Chat** on an Online model card to open Chat with that model selected.

You can also start a local GGUF model from the app with the **Start llama-server** button.

## 3.1 Start and manage chats

1. Open the **Chat** tab. It is the default tab.
2. Pick a model in the **Model** row. The list is grouped by backend: **Ollama**, **llama.cpp server** (this group also holds LM Studio, Jan and vLLM models), **OpenRouter**, **FreeLLMAPI**, **Claude (Anthropic)** and **OpenAI (Codex / GPT)**. Embedding-only Ollama models are left out because they cannot chat. Online providers appear only after you save their key in **Online**.
3. Type a message. Press **Enter** to send, or **Shift+Enter** to add a new line. The **Send** button does the same as Enter. One message can be up to 32,000 characters.
4. The reply streams into the chat. Press **Stop** to cancel it. Text that already arrived stays in the chat.
5. Press **Refresh models** after you pull or load a new model. If a backend is down, a hint above the messages tells you which one and why.

The left sidebar lists all chats. Each row shows the chat title and the provider and model it used last.

- **New chat** starts an empty chat. If a reply is streaming, press Stop first.
- **Rename** changes the title (up to 80 characters). A new chat takes its title from the first user message until you rename it.
- **Delete** removes a chat after a confirmation. If you delete the open chat, the app starts a new empty chat.
- A chat remembers its history, provider and model. Open an old chat and the app picks that model again. If you change the **Model** picker in an open chat, the app saves the new model for that chat right away.
- A new chat starts with the last model you used in this browser. Before you have used a model, the app picks a model from the llama.cpp group if one is there. Otherwise it picks the smallest Ollama chat model.

Chats are saved in `chats.json` in the data folder. Each chat also stores its own settings and optional workspace folder (see below).

**One operation at a time per chat.** While a reply streams, the app blocks new messages, delete, switching chats and compaction for that chat. The server answers HTTP 409 if a second request arrives anyway. Compaction also locks the chat while it runs.

**Errors and limits.**

- If the model is missing or the backend is down, the error is saved as an error notice in the chat. Error notices are not sent to the model on later messages.
- When the reply stops at the token limit, a warning shows under the reply: raise **Max tokens** in Chat settings, or ask the model to continue.
- Code blocks in replies have a **Copy** button.
- Replies support plain text, fenced code blocks, inline code and bold text.

## 3.2 Model settings for each chat

Open **Chat settings** in the chat header. Each chat has its own settings.

| Setting | Range and step in the UI | Default | Purpose |
|---|---|---|---|
| System prompt | Text, up to 8,000 characters | empty | Extra instructions for the model in this chat. Sent as a system message. |
| Temperature | 0 to 2, step 0.05 | 0.70 | Higher values give more varied replies. Lower values give more steady replies. |
| Top P | 0 to 1, step 0.01 | 0.90 | Nucleus sampling cut-off. |
| Top K (Ollama) | 0 to 200, step 1 | 40 | Ollama sampling limit. 0 turns top-k off. OpenAI-compatible servers ignore it. |
| Max tokens per reply | 0 to 131072, step 64 | 0 | 0 means the server default. A positive value caps the reply length. |
| Seed | 0 to 2147483647, or empty | empty | Empty picks a random seed each time. A fixed seed makes replies more repeatable. |
| Context size | 512 to 131072 tokens, step 512 | 8192 | Context window budget for this chat. |
| Max tool steps | 1 to 20, step 1 | 6 | Maximum workspace tool rounds for one reply. |

Which fields go to which backend:

| Setting | Ollama request | OpenAI-compatible request |
|---|---|---|
| System prompt | First system message | First system message |
| Temperature | `options.temperature` | `temperature` |
| Top P | `options.top_p` | `top_p` |
| Top K | `options.top_k` (when greater than 0) | Not sent |
| Max tokens per reply | `options.num_predict` (when greater than 0) | `max_tokens` (when greater than 0) |
| Seed | `options.seed` (when set) | `seed` (when set) |
| Context size | `options.num_ctx` | Not sent |

Notes:

- **Context size is not an OpenAI field.** For llama.cpp, LM Studio and Jan, the server sets its own context window. A managed llama-server started from the app gets the context size with `-c <context>` (see section 3.6).
- The app uses **Context size** for every backend to trim old history before it sends a request (see section 3.3).
- If the base URL does not end in `/v1`, the app adds `/v1` for model lists and chat requests.
- A new chat uses the defaults in the table. You can change settings before the first message and press **Save settings**. They are stored when the chat is created on the first send.
- **Save settings** stores the values for this chat. **Reset to defaults** fills the form with the defaults and marks it unsaved. Press **Save settings** to apply them.
- If you close the Chat settings panel without saving, the unsaved edits are dropped.
- The server checks every value. A value out of range or an unknown field is refused with an error message.

## 3.3 Estimates before you save

Both sliders show an estimate under the slider before you save.

**Context size slider.** The box reads like this:

> Current chat: about 1,200 tokens including the system prompt and workspace note. With a context of 4,096 tokens, this chat is about 29% full before saving.

- The estimate uses **about 4 characters = 1 token**, per non-error message with text in the current chat, plus the system prompt you typed or saved and the workspace note when a workspace is set. The estimate updates as you type in the system prompt box or change a slider, before you save.
- If you edited a slider but have not saved yet, the box also shows the saved context value.
- If the chat is larger than the chosen context, the box turns yellow and warns that older messages will be left out on the next message. It suggests **Compact**.
- At 90% or more full, the box also turns yellow.

When you send a message, the app trims history to fit the context:

- Error notices are left out. Empty messages are left out.
- At most the last 40 messages are considered.
- The newest message is always sent, even if it is larger than the free space.
- The app holds back space for the reply: `max(256, min(maxTokens or 1024, contextSize / 4))` tokens.
- The system prompt and the workspace note also count against the context.
- Older messages are dropped until the rest fits.

**Max tool steps slider.** The box reads like this:

> Tool steps: up to 6 workspace rounds per reply. One file read can add up to 64 KB (about 16,000 tokens) to the prompt, so large tool results can fill the context. Workspace: my-project.

- A single `workspace_read` can return up to 64 KB of text (about 16,000 tokens at 4 characters per token). Each tool round adds its file results to the prompt, so several large reads can fill the context quickly. The app trims old messages to fit the context size; the newest message is always kept.
- If the chat has no workspace, the box says: "No workspace is set, so tools stay off."

## 3.4 Server settings

Open **Server** in the chat header.

1. **Server URL** for llama.cpp, LM Studio, Jan or vLLM. Enter an `http://` or `https://` URL without a user name, password, query or `#` part. Press **Save URL**. Press **Reset** to remove the saved URL and use the default.
   - The line under the field shows the URL in use and where it comes from: saved here, default, or `HYDRA_LLAMACPP_URL` on the server. The environment variable takes priority over the saved URL.
2. **llama-server binary path (optional).** Enter the full path to `llama-server` or `llama`. Press **Save path**. Leave it empty and press **Save path** to go back to automatic detection.
   - The line under the field shows the binary that was found, with its style (`llama-server` or `llama`) and source, or says that no binary was found yet.

Common URLs:

| Server | URL |
|---|---|
| Ollama | `http://127.0.0.1:11434` (automatic; `HYDRA_OLLAMA_URL` to change) |
| llama.cpp `llama-server` | `http://127.0.0.1:8081` (native default) |
| LM Studio | `http://127.0.0.1:1234/v1` (turn on the local server in the Developer tab) |
| Jan | `http://127.0.0.1:1337/v1` (turn on the Local API Server) |
| llama.cpp inside Docker | default is `http://host.docker.internal:8081` |

The Server URL applies to the OpenAI-compatible backend only. Ollama uses `HYDRA_OLLAMA_URL`, the saved Ollama option or its default address.

Start external servers yourself. For example:

```bash
llama-server -m model.gguf --host 127.0.0.1 --port 8081
```

The app does not stop servers that you start yourself.

## 3.5 Optional workspace for each chat

A workspace is a folder that the model may work in for this chat. It is **off by default**.

1. Open **Workspace** in the chat header.
2. Press **Choose folder**. In the picker, browse folders, use the **Jump to** chips, or type a path and press **Go**. Press **Use this folder** to save it. Press **Cancel**, Escape or the backdrop to close the picker without changes.
3. The folder must exist and must be a folder. The server refuses a missing path, a file and relative paths.
4. The chat header shows a **Workspace: folder-name** badge. Hover it to see the full path.
5. Press **Clear** to remove the workspace from the chat.

Each chat has its own workspace. For a new chat that is not created yet, the choice is saved with the new chat when you send the first message.

When a workspace is set, the app adds a system note with the folder path. It also offers three workspace tools to the model:

| Tool | Arguments | Limits |
|---|---|---|
| `workspace_list` | `path` (optional; empty means the workspace root) | Lists folders first, then files. Up to 200 entries. Symlinks are skipped. |
| `workspace_read` | `path` (required) | UTF-8 text only. Up to 64 KB. Binary files (with a zero byte) are refused. |
| `workspace_write` | `path` and `content` (required) | Up to 128 KB. Creates missing parent folders. Replaces the whole file. |

**Path rules.** These apply to every tool path:

- Paths are relative to the workspace folder.
- Absolute paths are refused (for example `/etc/passwd` or `C:\Windows\win.ini`).
- `..` parts are refused.
- Symlinks are resolved. A path that points outside the workspace is refused.
- Writing through a symbolic link is refused. The app checks the parent folder again after it creates folders.

When the model calls a tool, the server runs it and returns the result or an `Error: ...` text to the model. The app streams a tool note to the UI. Each saved reply lists the tools it used, for example `Workspace tools: write notes/out.txt (5 bytes)`. The model can use at most **Max tool steps** rounds per reply. If it still asks for tools after that, the reply stops with a notice: "Stopped after N workspace tool steps. Send another message to continue."

Details:

- Tool definitions are sent only when a workspace is set.
- Not all models can call tools. If a model never calls a tool, the workspace has no effect on its replies.
- If the folder was deleted or moved after you saved it, tools turn off for that send. Choose an existing folder again or clear the workspace.
- Workspace tools are the only way the model can touch files. There is no shell tool. Still, the model writes files on your computer.

> **Careful:** A workspace lets the model create and replace files in that folder. Writes replace whole files. The app cannot undo a write. Use a folder made for the task, check the files the model changed, and keep backups (see chapter 4).

## 3.6 Start llama-server button

The **Start llama-server** button in the model row opens the **Managed llama-server** panel. Use it to run a GGUF model from your local library without a terminal.

1. Make sure a GGUF model file is in one of your provider folders. The **Library** tab shows the files the app found. Vision projector files (`mmproj...gguf`) are left out of the model list.
2. Press **Start llama-server** to open the panel. The panel shows the binary status, the model list, **Port** and **Context size**.
3. Pick a model, check the port and set the context size:
   - Port: whole number from 1024 to 65535. It is pre-filled from the port of the saved local server URL, or 8081.
   - Context size: whole number from 512 to 1048576. It is pre-filled from the current chat's **Context size** setting.
4. Press **Start llama-server**. The status badge goes from **Starting…** to **Running**, or to **Failed**.
5. When it is running, the app saves the chat server URL `http://127.0.0.1:<port>`, refreshes the model list and shows a message. Pick the model in the **Model** row and chat.
6. Press **Stop llama-server** to stop it. Closing Hydra LLM Studio also stops a managed server. A server you started yourself in a terminal is not stopped by the app.

How the app starts the model:

- With `llama-server`:
  `llama-server -m <model path> --host 127.0.0.1 --port <port> -c <context>`
- With the newer `llama` command:
  `llama serve -m <model path> --host 127.0.0.1 --port <port> -c <context>`

The argument list is fixed. The app never uses a shell. The server listens on `127.0.0.1` only. Its output is shown in the log box, with color codes removed (last 4,000 characters).

How the binary is found, in order:

1. `HYDRA_LLAMA_SERVER_BIN` environment variable.
2. Saved **llama-server binary path** under **Server**.
3. `llama-server`, then `llama`, on `PATH`.
4. Common install folders: on Windows `%LOCALAPPDATA%\Microsoft\WinGet\Links`, `~/.local/bin` and `~/.llama-app`; on macOS and Linux `~/.local/bin`, `~/.llama-app`, `/usr/local/bin`, `/opt/homebrew/bin` and `/usr/bin`.

If no binary is found, the panel says so and **Start llama-server** stays disabled. Install llama.cpp in the **Install** tab, or enter the full path under **Server**. If the app finds the wrong command, set the exact path under **Server**.

Rules and status:

- **One managed server at a time.** A second start while a server is starting or running fails with "llama-server is already running from Hydra. Stop it before you start another model."
- Readiness: the app polls `http://127.0.0.1:<port>/v1/models`. Once it answers, the status becomes **Running**.
- If the server does not answer within 30 seconds, the app marks it **Failed**, stops the process and shows "llama-server did not answer in time. Read its output below."
- If the process exits with a non-zero code on its own, the status becomes **Failed** with "llama-server stopped with exit code N."
- Port or context values outside the allowed ranges are refused before the process starts.
- If `HYDRA_LLAMACPP_URL` is set, it still overrides the saved URL. The **Server** panel shows which URL is in use.
- In Docker, the app looks for the binary inside the container. The Docker image does not include llama-server, so the panel normally reports that no binary was found. Run llama-server on your computer instead and set the URL under **Server**. The Docker default is `http://host.docker.internal:8081`.

## 3.7 Compact a long chat

When a chat grows past its context size, the app drops the oldest messages before it sends a request. Compaction saves the key points first.

1. Open a chat with at least 3 messages that have text and are not error notices. The **Compact** button is disabled until then.
2. Press **Compact**. Confirm the dialog. It says that older messages become one model-written summary, that the last 2 messages stay, and which model is used.
3. The app sends the older transcript to the chat's model with a summarization instruction. It replaces the older messages with one **Chat summary** message that has a **compacted** badge. The last 2 messages stay after it.
4. A message reports how many messages were replaced: "Compacted N messages into a summary."
5. The next time you send a message, the model gets the summary first (as a user turn starting "Summary of the earlier conversation in this chat:"), then the kept messages.

Notes:

- Compaction uses the chat's model. If the chat has no model, the server answers with "Pick a model before you compact this chat."
- Error notices do not count as messages. Error notices before the kept messages are dropped.
- If there are not enough messages to replace, the server answers "Not enough messages to compact. Send more messages first."
- If the model returns an empty summary, compaction fails with an error. The chat stays as it was.
- Compaction can take a while. The chat is locked while it runs (one operation at a time).
- The API allows `keepRecent` from 0 to 50 (`POST /api/chats/:id/compact`). The button always keeps the last 2 messages.
- Make a backup before you compact an important chat. See chapter 4 for the **Backup** tab.

## 3.8 Check it works

1. Start Ollama or open the llama-server panel and start a model. Press **Refresh models**. The **Model** row lists at least one model.
2. Send "Hello". The reply streams in. Press **Stop** during a long reply and check that the partial text stays.
3. Open **Chat settings**. Move **Context size** and **Max tool steps**. Check that both estimate boxes change before you save. Press **Save settings**, open a new chat, and check that the new chat shows the defaults.
4. Open **Workspace**, choose an empty test folder and check the badge. Ask a model that supports tool calls to write a small file, for example: "Use workspace_write to create hello.txt with the text hello." Check the `Workspace tools:` line and the file. Then press **Clear**.
5. In the llama-server panel, pick a GGUF model, press **Start llama-server**, wait for **Running**, pick the model in the **Model** row and send a message. Press **Stop llama-server** when you are done.
6. In a chat with 3 or more messages, press **Compact** and confirm. Check the **Chat summary** message and ask a follow-up question.

## 3.9 Quick fixes

| What you see | What to do |
|---|---|
| "No chat models found — start Ollama or llama-server" | Start Ollama or a chat server. Press **Refresh models**. Check the URL under **Server**. In Docker, check `HYDRA_LLAMACPP_URL` and `HYDRA_OLLAMA_URL`. |
| Hint says a backend is not reachable | Start that server, or correct the URL or environment variable. The chat still keeps its model for when the server returns. |
| **Start llama-server** is disabled | No GGUF model is in the library, or no binary was found. Download a GGUF file in **Models**, install llama.cpp in **Install**, or set the binary path under **Server**. |
| The model does not use workspace tools | Check the workspace badge. Use a model with tool calling. Raise **Max tool steps** if the notice says the limit was reached. |
| **Compact** is disabled | The chat needs at least 3 non-error messages with text. |
| A reply stops early with a token-limit warning | Raise **Max tokens per reply** in **Chat settings**, or ask the model to continue. |
