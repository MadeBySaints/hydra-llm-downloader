# 2. Models, libraries and disk space

Hydra LLM Studio helps you find models, download them, see what is on your disks, and remove models you no longer need.

This chapter covers:

- The model tabs and what each one does.
- The Models card browser (Hugging Face, ModelScope and Ollama library) with features, filters and sorting.
- The Library tabs, default-location detection, local model cards and delete buttons.
- Disk space on all disks.
- Ongoing downloads with live progress on the Downloads tab, plus download settings and progress on each model card.
- Online providers (OpenRouter, FreeLLMAPI, Claude, OpenAI) and CLI tools.

You need an internet connection for the online browsers, model downloads and Ollama pulls. Your local library and disk details work without the internet.

## 2.1 The model tabs

Open the top bar and pick a tab:

| Tab | What you do there |
|---|---|
| **Models** | See suggested models for this computer. Browse cards from Hugging Face, ModelScope and the Ollama library with supported features, **Fits this PC**, filters, sorting and **Download** on each card. |
| **Online** | See local APIs that are running (Ollama, llama.cpp, LM Studio, Jan, vLLM, FreeLLMAPI). Save API keys for OpenRouter, FreeLLMAPI, Claude and OpenAI, browse and filter their models, send one to Chat, and install or update Claude Code, Codex CLI and FreeLLMAPI. |
| **Library** | Tabs for **Local models**, **Ollama**, **Hugging Face**, **llama.cpp**, **ModelScope** and **Ollama library**, shown as card grids. Detect models in default provider folders, see sizes and free disk space, delete models, open Ollama tags inside the card and pull models. |
| **Downloads** | Ongoing downloads with live progress per model and per file (pause, resume, retry, cancel) and no scroll jump on updates, plus bandwidth limits, priority and parallel downloads. Progress bars also show on the cards that started each download or pull. |
| **Folders** | Pick one download folder for each provider: Hugging Face, Ollama, llama.cpp and ModelScope. |
| **System** | See CPU, memory, GPU and every disk or volume. Enter manual details if the app cannot measure them. |

## 2.2 Suggested models for this computer

The top of the **Models** tab shows a list of models that may fit this computer.

- **Usable memory** is the VRAM of a GPU with a real backend. If there is no such GPU, it is the total RAM of the computer.
- **Needed memory** is the model file size × 1.1. The extra 10% covers context and overhead.
- **Great**: needed memory is 60% or less of usable memory.
- **Fits**: 90% or less.
- **Tight**: 100% or less.
- **Too large**: more than 100%, or not enough free disk space.

Press **Download** on a suggestion to queue its files through the Hugging Face provider. Progress, speed and pause/resume/cancel controls show right on the card.

To change the memory or GPU values that suggestions use, open the **System** tab and turn on **Use manual details**. The suggestions update when you save.

## 2.3 Online model browsers

Each provider has its own online browser:

| Service | Where to find it | How it loads |
|---|---|---|
| Hugging Face | **Models** tab, source tab: **Hugging Face** | Official Hugging Face API |
| ModelScope | **Models** tab, source tab: **ModelScope** | ModelScope search API |
| Ollama library | **Models** tab, source tab: **Ollama library**, or **Library** tab → **Ollama library** | Public pages on ollama.com |
| llama.cpp (GGUF files) | **Models** tab, Hugging Face or ModelScope | GGUF files from those two services |
| OpenRouter, FreeLLMAPI, Claude, OpenAI | **Online** tab | Provider API with your own key |

### Hugging Face

1. Open **Models** and press **Hugging Face** in the source tabs.
2. Each model card shows what the model supports (for example Tools, Vision, Reasoning), parameters, estimate size and a title link. Click the title or **Open page ↗** to open the page on huggingface.co that serves the model.
3. **Fits this PC** is on by default and uses your GPU VRAM or RAM and free disk. Turn it off to see every model. Keep **GGUF only** on to hide models without GGUF files. Turn on **Uncensored only** to show only uncensored and abliterated models (matched from the model name, tags and description).
4. Use feature chips, sorting and the search box (`qwen3 gguf`) to narrow the cards. Press **Load more** for more results.
5. Press **Download** on a card to start its main GGUF file, or **View files** to choose exact files. The file view shows revision, licence, target folder and each file with size and type. Files with a published hash show a **SHA-256** badge.
6. Tick the files you want. If a repository has one main GGUF file, the app selects it. If it has more than one, the app selects the `Q4_K_M` file when it exists. Use **Select all**, **Select GGUF files** or **Clear** to change the selection.
7. Tick **Priority download** if this download should start first and use the priority rate.
8. Press **Download selected**. Progress, speed and pause/resume/cancel controls show on the card.

Some models are **gated** (you must accept a licence on huggingface.co first). For those models:

1. Open the model page on huggingface.co and accept its licence.
2. In **Models**, open **Hugging Face token** under the search row.
3. Paste a Hugging Face access token and press **Save token**.

The token is stored in your local `config.json` in the data folder. The app shows it masked and never shows it in full again. The **Remove** button deletes the saved token. API answers never return the token in clear text.

Lookups to Hugging Face are rate limited and cached. The note under the search row shows the current limit and free slots. Cached lookups do not use a slot. Downloads do not count against the lookup limit. They use the bandwidth limits.

### ModelScope

1. In **Models**, press **ModelScope** in the source tabs.
2. Leave the search box empty and press **Search** to browse, or type a search and press **Search**.
3. Keep or turn off **GGUF only**. The filter runs after the list loads. A page can show fewer models because of that. **Fits this PC** and the feature chips work here too.
4. Press **Load more** to get the next page.
5. Press **View files**, tick files, and press **Download selected** in the same way as for Hugging Face. You can also press **Download** directly on a card.

ModelScope lists models in its own default order. The sort picker is off for ModelScope. For private or restricted models, open **ModelScope token** under the search row, paste an access token from your ModelScope account, and press **Save token**. The token is masked in the same way as the Hugging Face token.

Files from both services go to the folder for that provider. Each download keeps a `hydra-model.json` sidecar with the repository, revision, licence and hash details.

### Ollama library

Open **Library** and press **Ollama library**.

Ollama has no public search API. The app reads the public pages on ollama.com instead: the library page, the search page and the tags page for each model. Results are cached for 5 minutes.

1. Leave the search box empty and press **Browse** to see the library. Or type a name, for example `qwen3`, and press **Search**.
2. Pick **Most popular** or **Newest** in the sort picker. The app loads the list again.
3. Each model card shows the model name, a short description, capabilities (such as `tools` or `thinking`), model sizes, the number of pulls and the number of tags. A link opens the model on ollama.com in a new tab.
4. Press **View tags** to open the tags inside that model card. The card expands in place and the page stays where it is. Each tag is a small card with its size, context window and digest when the page lists them. Press **Hide tags** to close them.
5. Press **Pull** next to a tag. Progress, speed and errors show right on the model card, and on the matching model in the **Ollama** tab.

Use the **Installed only** switch and the capability filter to narrow large lists. The **Ollama library** source in the **Models** tab also lists sizes and starts pulls from the card.

A pull runs through your Ollama server. The model must be reachable. Hydra LLM Studio does not download Ollama models by itself.

The Ollama library needs an internet connection. If ollama.com cannot be reached, the tab shows an error with a **Try again** button.

`HYDRA_OLLAMA_LIBRARY_URL` changes the base address that the browser reads. Use it only for tests or a local mirror. The default is `https://ollama.com`.

There is no separate online browser for llama.cpp. llama.cpp models are GGUF files. Get them from Hugging Face or ModelScope in the **Models** tab.

## 2.4 Local models and model space

Open **Library**. The tabs at the top are **Local models**, **Ollama**, **Hugging Face**, **llama.cpp**, **ModelScope** and **Ollama library**, each with a count. Models show as cards in a grid.

Press **Detect default locations** on **Local models** to scan the folders that Ollama, Hugging Face, ModelScope, LM Studio and Jan use by default. The scan is read-only. Each location shows its path, file or model count and total size. For GGUF folders, press **Use this folder** to make it the download folder for that provider; Ollama's own store is listed so you can find it, and its models appear in the **Ollama** tab when Ollama runs.

The top of the **Local models** tab shows:

- **Model space used**: the total of GGUF files in your provider folders plus models stored by Ollama. It also shows the two parts separately.
- **Folder cards** for Hugging Face, Ollama, llama.cpp and ModelScope. Each card shows how many bytes and how many files are in that folder, the folder path, and the free and total space on the disk that holds it.
  - A **temporary** badge means the folder is outside a Docker host mount. Files there are lost when the container is rebuilt or removed.
  - A **no folder yet** badge means the folder does not exist. The app creates it when needed.
- **Ollama models** in the **Ollama** tab, from your Ollama server. Each card shows the name, size, parameter size, quantisation, family and update date, with **Delete**.
- **GGUF model files** found in your provider folders, grouped in the **Hugging Face**, **llama.cpp** and **ModelScope** tabs as cards. Each card shows the file name, provider, quant, size, source repository and revision when known, and badges:
  - **vision projector** for `mmproj` files. These are not chat models.
  - **in use by llama-server** when the managed llama-server is serving that file.
  - **SHA-256 checked** or **not checked** when the source published a hash.
  - **temporary** in Docker when the folder is outside a host mount.

### Delete a model

You can delete models from the **Library** tab:

- **Ollama models**: press **Delete** and confirm. The app asks your Ollama server to delete the model. If Ollama is not reachable, the tab shows a notice.
- **GGUF files**: press **Delete** and confirm. The app removes the file from disk. The confirmation shows the size of the file. This cannot be undone.

Rules for deletes:

- The browser can only delete files that the server-side folder scan found. It cannot name a path of its own.
- You cannot delete a GGUF file while the managed llama-server is serving it. The app refuses the delete and shows a message. Stop llama-server first (see **Chat → Start llama-server**).
- After a delete, the list and totals refresh. Disk free space updates as well.

Press **Refresh** in a section to load the list and the space figures again.

## 2.5 Model folders

Open the **Folders** tab. You see one card for each provider: Hugging Face, Ollama, llama.cpp and ModelScope.

Each card shows:

- **Folder in app**: the path the app writes to.
- **On your host**: the real path on your computer when the app runs in Docker and knows the host mount. In local mode, the folder is already a real path on this computer.

Press **Change folder** to open the folder picker:

1. Click a subfolder to enter it, or click a drive or mount in the **Jump to** row.
2. Type a path in the box and press **Go** to go straight to it.
3. Press **Select this folder** to save. Press **Use default** to go back to the default folder for that provider.

Default folders sit under the data folder, one folder per provider (for example `hydrallmstudio-data/huggingface` and `hydrallmstudio-data/ollama`). On a normal local run you can pick any folder on any drive.

In Docker, a folder inside a host mount is marked **kept**. A folder outside a host mount is marked **temporary**, and the picker shows a warning before you save.

## 2.6 Free space on all disks

Open the **System** tab and look at **Disks and volumes**.

The app lists every disk or volume it can see:

- The label and the path or mount point (for example `C:` and `C:/` on Windows, or `/home` on Linux).
- A small usage bar.
- Free space and total space.
- Used space and used percent.

The volume that holds your data folder has a **holds data folder** badge. Use it to see where Hydra LLM Studio saves chats, settings and backups.

How the disks are found:

- **Windows**: the app checks each drive letter it can see.
- **macOS and Linux**: the app reads the disk list from `df` and skips pseudo file systems such as `tmpfs`, `proc`, `sysfs` and `overlay`. It also skips system mounts such as `/proc`, `/sys`, `/dev` and `/run`.
- **Docker**: the container sees only the volumes you mount. In Docker, mount the folders you want to see. The disk that holds the data folder is always included as a fallback.

The folder cards in **Library** show free and total space for each model folder's disk too. That helps when you keep models on different drives.

Manual overrides in **System** (GPU and RAM) change model suggestions. They do not change disk measurements.

## 2.7 Download settings and bandwidth

Open the **Downloads** tab.

### Bandwidth and parallelism

- **No limit (unlimited)**: turn this on to remove all bandwidth limits.
- **Total MB/s**: the maximum for all downloads together.
- **Per download MB/s**: the maximum for each normal download.
- **Priority MB/s**: the rate for priority downloads. It starts at 2× the per-download rate until you set it yourself.
- **Parallel downloads**: how many downloads run at once (1 to 10).

Press **Save limits**. Changes apply to running downloads within a moment. Limits are in MB/s, where 1 MB = 1,000,000 bytes.

The top of the **Downloads** tab lists ongoing downloads. Each model group shows an overall progress bar, saved and total size, percent, speed and time left. Each file row shows its own progress bar, size, percent, speed or file check, and **Pause**, **Resume**, **Retry**, **Remove** or **Cancel** buttons. Use **Pause all**, **Resume all**, **Retry failed** or **Cancel all** on a group. Running Ollama pulls show under **Ollama pulls** with **Stop waiting**. The list refreshes about once per second while the tab is visible and shows "No downloads in progress" when the queue is empty. Rows update in place, so the list keeps your scroll position and button focus and does not jump back to the top.

There is no model download box or installed model list here. Start downloads and pulls from model cards in **Models**, **Library** and **Online**. Each card that is downloading also shows its own progress bar, speed, size and **Pause**, **Resume**, **Cancel** or **Retry** buttons.

Downloads use `.part` files while they run. They continue with HTTP Range requests when the server supports them, check SHA-256 when the source publishes a hash, and retry on short network errors.

When you use the bundled Ollama service from `docker compose --profile ollama`, its pulls go through the app's local tunnel, so the total MB/s limit also applies. An Ollama server on your host downloads by itself and is not limited by the app.

## 2.8 Pick model sizes that fit

- A model needs about 1.1× its file size in memory or VRAM, more for long contexts.
- Check **System** for measured GPU VRAM and RAM. Enter manual values if the app cannot measure them.
- Check free space on the target disk in **System** or in the **Library** folder cards.
- Quantisation matters: `Q4_K_M` files are a common balance of size and quality. `Q8_0` and `F16` files are larger.
- A GGUF file in a provider folder and an Ollama model are separate copies. If both exist, both count in the total.
- Delete models you no longer use in **Library** to free space before you download a new one.

## 2.9 Check it works

1. Open **Models**. The **Suggested for your machine** list appears, and the model browser loads cards from Hugging Face. **Fits this PC** is on by default.
2. Switch to **ModelScope** and browse, then back to **Hugging Face**. Open **View files** on a small GGUF model, tick one file and press **Download selected**. Progress shows on the card.
3. Open **Library → Local models**. The downloaded file appears as a card in the matching provider tab, and the folder card shows the space used and free space on that disk. Press **Detect default locations** to find models in standard provider folders.
4. Open **System**. **Disks and volumes** lists each disk with its free space and marks the volume with **holds data folder**.
5. Open **Library → Ollama library**. Browse or search, press **View tags** on a model, and press **Pull** on a small tag. The tags open inside the card and the pull shows progress there.
6. Open **Downloads**. A running download shows in **Ongoing downloads** with its progress bar, speed and pause/cancel buttons. With nothing downloading, the list says "No downloads in progress".
7. In **Library → Local models**, press **Delete** on a model you do not need and confirm. The model disappears and the free space increases.
8. Open **Online**. Detected local APIs appear, and provider cards let you save a key and browse models.

If an online browser or a pull fails, read the error message in the tab. Check your internet connection and, for pulls, that Ollama is running.

## 2.10 Online models and CLI tools

Open the **Online** tab.

- **Running on this machine** lists local APIs that answer now, with their address, model count and a **Use in Chat** or **Open Chat** button. Press **Detect again** after you start a local server. Detection checks Ollama, llama.cpp, LM Studio, Jan, vLLM and FreeLLMAPI.
- **Online providers (BYOK)** has cards for **OpenRouter**, **FreeLLMAPI**, **Claude (Anthropic)** and **OpenAI (Codex / GPT)**. Paste your own API key and press **Save key**. The saved key shows only in masked form, and **Remove key** deletes it. FreeLLMAPI also lets you edit its address (default `http://127.0.0.1:3001`).
- Each provider card has a model browser with search, **Free only**, a feature filter and sorting. Press **Use in Chat** on a model to open Chat with that model selected.
- **Tools** lists **Claude Code**, **Codex CLI** and **FreeLLMAPI** with **Install** or **Update** buttons (fixed commands, live output) and **More options** for the **Install** tab. On Windows, FreeLLMAPI installs and updates its Microsoft Store app through winget.

An online model needs its provider's key saved and accepted before **Use in Chat** appears. OpenRouter keys are checked with the provider; an invalid key shows an error instead of Connected. Keys are stored in `config.json` on this computer, are never shown in full and are left out of backups.
