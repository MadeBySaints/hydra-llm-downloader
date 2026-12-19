# 2. Models, libraries and disk space

HydraLLMStudio helps you find models, download them, see what is on your disks, and remove models you no longer need.

This chapter covers:

- The model tabs and what each one does.
- The online model browsers for Hugging Face, ModelScope and the Ollama library.
- The local model library, model folders and delete buttons.
- Disk space on all disks.
- The download queue, bandwidth limits and Ollama pulls.

You need an internet connection for the online browsers, model downloads and Ollama pulls. Your local library and disk details work without the internet.

## 2.1 The model tabs

Open the top bar and pick a tab:

| Tab | What you do there |
|---|---|
| **Models** | See suggested models for this computer. Browse or search Hugging Face and ModelScope. Pick files and start a download. |
| **Library** | See every model on this computer (GGUF files in your folders and models in Ollama), its size, its folder and free disk space. Delete models. Browse the online Ollama library and pull models. |
| **Downloads** | Watch the download queue and Ollama pulls. Set bandwidth limits, priority and parallel downloads. |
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

Press **Download** on a suggestion to queue its files through the Hugging Face provider. The app then opens the **Downloads** tab.

To change the memory or GPU values that suggestions use, open the **System** tab and turn on **Use manual details**. The suggestions update when you save.

## 2.3 Online model browsers

Each provider has its own online browser:

| Service | Where to find it | How it loads |
|---|---|---|
| Hugging Face | **Models** tab, provider switch: **Hugging Face** | Official Hugging Face API |
| ModelScope | **Models** tab, provider switch: **ModelScope** | ModelScope search API |
| Ollama library | **Library** tab → **Ollama library** | Public pages on ollama.com |
| llama.cpp (GGUF files) | **Models** tab, Hugging Face or ModelScope | GGUF files from those two services |

### Hugging Face

1. Open **Models** and press **Hugging Face** in the provider switch.
2. Leave the search box empty and press **Browse** to see popular models. Or type a search, for example `qwen3 gguf`, and press **Search**.
3. Pick a sort order: **Most downloads**, **Trending**, **Most likes** or **Recently updated**.
4. Keep **GGUF only** on to hide models that have no GGUF files. Turn it off to see all models.
5. Press **Load more** to get more results. When the list ends, the page shows **End of results**.
6. Press **View files** on a model card. The file view shows the revision, the licence, the target folder and each file with its size and type. GGUF files show a quant badge (for example `Q4_K_M`). Files with a published hash show a **SHA-256** badge.
7. Tick the files you want. If a repository has one main GGUF file, the app selects it. If it has more than one, the app selects the `Q4_K_M` file when it exists. Use **Select all**, **Select GGUF files** or **Clear** to change the selection.
8. Tick **Priority download** if this download should start first and use the priority rate.
9. Press **Download selected**. The app opens **Downloads**.

Some models are **gated** (you must accept a licence on huggingface.co first). For those models:

1. Open the model page on huggingface.co and accept its licence.
2. In **Models**, open **Hugging Face token** under the search row.
3. Paste a Hugging Face access token and press **Save token**.

The token is stored in your local `config.json` in the data folder. The app shows it masked and never shows it in full again. The **Remove** button deletes the saved token. API answers never return the token in clear text.

Lookups to Hugging Face are rate limited and cached. The note under the search row shows the current limit and free slots. Cached lookups do not use a slot. Downloads do not count against the lookup limit. They use the bandwidth limits.

### ModelScope

1. In **Models**, press **ModelScope** in the provider switch.
2. Leave the search box empty and press **Browse**, or type a search and press **Search**.
3. Keep or turn off **GGUF only**. The filter runs after the list loads. A page can show fewer models because of that.
4. Press **Load more** to get the next page.
5. Press **View files**, tick files, and press **Download selected** in the same way as for Hugging Face.

ModelScope lists models in its own default order. The sort picker is off for ModelScope. For private or restricted models, open **ModelScope token** under the search row, paste an access token from your ModelScope account, and press **Save token**. The token is masked in the same way as the Hugging Face token.

Files from both services go to the folder for that provider. Each download keeps a `hydra-model.json` sidecar with the repository, revision, licence and hash details.

### Ollama library

Open **Library** and press **Ollama library**.

Ollama has no public search API. The app reads the public pages on ollama.com instead: the library page, the search page and the tags page for each model. Results are cached for 5 minutes.

1. Leave the search box empty and press **Browse** to see the library. Or type a name, for example `qwen3`, and press **Search**.
2. Pick **Most popular** or **Newest** in the sort picker. The app loads the list again.
3. Each model card shows the model name, a short description, capabilities (such as `tools` or `thinking`), model sizes, the number of pulls and the number of tags. A link opens the model on ollama.com in a new tab.
4. Press **View tags** to see the tags for that model. Each tag shows its size, context window and digest when the page lists them.
5. Press **Pull** next to a tag.

A pull runs through your Ollama server. The model must be reachable. Progress, speed and errors show in **Downloads → Ollama**. HydraLLMStudio does not download Ollama models by itself.

The Ollama library needs an internet connection. If ollama.com cannot be reached, the tab shows an error with a **Try again** button.

`HYDRA_OLLAMA_LIBRARY_URL` changes the base address that the browser reads. Use it only for tests or a local mirror. The default is `https://ollama.com`.

There is no separate online browser for llama.cpp. llama.cpp models are GGUF files. Get them from Hugging Face or ModelScope in the **Models** tab.

## 2.4 Local models and model space

Open **Library** and stay on **Local models**.

The top of the tab shows:

- **Model space used**: the total of GGUF files in your provider folders plus models stored by Ollama. It also shows the two parts separately.
- **Folder cards** for Hugging Face, Ollama, llama.cpp and ModelScope. Each card shows how many bytes and how many files are in that folder, the folder path, and the free and total space on the disk that holds it.
  - A **temporary** badge means the folder is outside a Docker host mount. Files there are lost when the container is rebuilt or removed.
  - A **no folder yet** badge means the folder does not exist. The app creates it when needed.
- **Ollama models** from your Ollama server. Each row shows the name, size, parameter size, quantisation, family and update date.
- **GGUF model files** found in your provider folders. Each row shows the file name, provider, quant, size, source repository and revision when known, and badges:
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

The volume that holds your data folder has a **holds data folder** badge. Use it to see where HydraLLMStudio saves chats, settings and backups.

How the disks are found:

- **Windows**: the app checks each drive letter it can see.
- **macOS and Linux**: the app reads the disk list from `df` and skips pseudo file systems such as `tmpfs`, `proc`, `sysfs` and `overlay`. It also skips system mounts such as `/proc`, `/sys`, `/dev` and `/run`.
- **Docker**: the container sees only the volumes you mount. In Docker, mount the folders you want to see. The disk that holds the data folder is always included as a fallback.

The folder cards in **Library** show free and total space for each model folder's disk too. That helps when you keep models on different drives.

Manual overrides in **System** (GPU and RAM) change model suggestions. They do not change disk measurements.

## 2.7 Downloads, bandwidth and Ollama pulls

Open the **Downloads** tab.

### Bandwidth and parallelism

- **No limit (unlimited)**: turn this on to remove all bandwidth limits.
- **Total MB/s**: the maximum for all downloads together.
- **Per download MB/s**: the maximum for each normal download.
- **Priority MB/s**: the rate for priority downloads. It starts at 2× the per-download rate until you set it yourself.
- **Parallel downloads**: how many downloads run at once (1 to 10).

Press **Save limits**. Changes apply to running downloads within a moment. Limits are in MB/s, where 1 MB = 1,000,000 bytes.

### Queue

The queue shows each download with progress, speed, priority and state. You can pause, resume, cancel, retry or remove a job. **Clear finished** removes done, failed and cancelled jobs from the list. The queue is saved across restarts: running jobs come back paused.

Downloads use `.part` files while they run. They continue with HTTP Range requests when the server supports them, check SHA-256 when the source publishes a hash, and retry on short network errors.

### Ollama section

The top of **Downloads** shows whether Ollama is reachable and its address. Enter a model name such as `qwen3:8b` and press **Pull model** to pull it directly. Active and recent pulls show progress, size and speed. **Abort** stops waiting for the pull; Ollama may continue in the background. **Pull again** starts it again after a failure.

**Installed models** lists the models stored by Ollama with their size and details. **Delete** removes one after you confirm.

When you use the bundled Ollama service from `docker compose --profile ollama`, its pulls go through the app's local tunnel, so the total MB/s limit also applies. An Ollama server on your host downloads by itself and is not limited by the app.

## 2.8 Pick model sizes that fit

- A model needs about 1.1× its file size in memory or VRAM, more for long contexts.
- Check **System** for measured GPU VRAM and RAM. Enter manual values if the app cannot measure them.
- Check free space on the target disk in **System** or in the **Library** folder cards.
- Quantisation matters: `Q4_K_M` files are a common balance of size and quality. `Q8_0` and `F16` files are larger.
- A GGUF file in a provider folder and an Ollama model are separate copies. If both exist, both count in the total.
- Delete models you no longer use in **Library** to free space before you download a new one.

## 2.9 Check it works

1. Open **Models**. The **Suggested for your machine** list appears, and the Hugging Face browser loads popular models.
2. Switch to **ModelScope** and browse. Switch back to **Hugging Face** and open **View files** on a small GGUF model.
3. Tick one file and press **Download selected**. The **Downloads** tab opens and shows the job.
4. Open **Library → Local models**. The downloaded file appears in **GGUF model files**, and the folder card shows the space used and free space on that disk.
5. Open **System**. **Disks and volumes** lists each disk with its free space and marks the volume with **holds data folder**.
6. Open **Library → Ollama library**. Browse or search, press **View tags** on a model, and press **Pull** on a small tag. The pull shows in **Downloads → Ollama**.
7. In **Library → Local models**, press **Delete** on a model you do not need and confirm. The model disappears and the free space increases.

If an online browser or a pull fails, read the error message in the tab. Check your internet connection and, for pulls, that Ollama is running.
