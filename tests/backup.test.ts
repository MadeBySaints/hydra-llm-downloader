import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import {
  BackupError,
  MAX_BACKUPS,
  backupsDir,
  createBackup,
  deleteBackup,
  listBackups,
  readBackupText,
  restoreBackup,
} from "../src/core/backup.ts";
import { getConfig, resetConfigCache, setProviderOption } from "../src/core/config.ts";
import { getChatStore, resetChatStoreForTests } from "../src/chat/store.ts";

const originalEnv = { HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR };
let tempDir = "";
let workspaceDir = "";

beforeEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = mkdtempSync(join(tmpdir(), "hydra-backup-")).replace(/\\/g, "/");
  workspaceDir = `${tempDir}/workspace`;
  mkdirSync(workspaceDir, { recursive: true });
  process.env.HYDRA_DATA_DIR = tempDir;
  resetConfigCache();
  resetChatStoreForTests();
});

afterAll(() => {
  resetChatStoreForTests();
  resetConfigCache();
  if (originalEnv.HYDRA_DATA_DIR === undefined) delete process.env.HYDRA_DATA_DIR;
  else process.env.HYDRA_DATA_DIR = originalEnv.HYDRA_DATA_DIR;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

function seed(): { chatId: string; backupName: string } {
  setProviderOption("huggingface", "token", "hf_supersecret");
  setProviderOption("huggingface", "endpoint", "https://hf.example");
  setProviderOption("openrouter", "key", "sk-or-supersecret");
  setProviderOption("llamacpp", "url", "http://127.0.0.1:8081");
  const store = getChatStore();
  const chat = store.create({
    title: "Keep me",
    provider: "ollama",
    model: "qwen3:8b",
    settings: { temperature: 0.2, maxSteps: 4, contextSize: 4096 },
    workspace: workspaceDir,
  });
  store.appendMessage(chat.id, { role: "user", content: "Hello backup" });
  store.appendMessage(chat.id, { role: "assistant", content: "Saved reply", provider: "ollama", model: "qwen3:8b" });
  const backup = createBackup();
  return { chatId: chat.id, backupName: backup.name };
}

describe("backups", () => {
  test("writes a valid backup with chats and settings, without secrets", () => {
    const { chatId, backupName } = seed();
    expect(backupName).toMatch(/^backup-\d{8}-\d{6}-\d{3}-[0-9a-f]{6}\.json$/);

    const info = listBackups()[0]!;
    expect(info.name).toBe(backupName);
    expect(info.valid).toBe(true);
    expect(info.chatCount).toBe(1);
    expect(info.reason).toBe("manual");
    expect(info.sizeBytes).toBeGreaterThan(0);
    expect(info.createdAt).toBeTruthy();

    const text = readBackupText(backupName).content;
    expect(text).not.toContain("hf_supersecret");
    expect(text).not.toContain("sk-or-supersecret");
    const payload = JSON.parse(text);
    expect(payload.format).toBe("hydrallmstudio-backup");
    expect(payload.version).toBe(1);
    expect(payload.app.name).toBe("hydrallmstudio");
    expect(payload.config.providerOptions.huggingface).toEqual({ endpoint: "https://hf.example" });
    expect(payload.config.providerOptions.openrouter).toEqual({});
    expect(payload.config.providerOptions.llamacpp.url).toBe("http://127.0.0.1:8081");
    expect(payload.chats).toHaveLength(1);
    expect(payload.chats[0]).toMatchObject({
      id: chatId,
      title: "Keep me",
      provider: "ollama",
      model: "qwen3:8b",
      workspace: workspaceDir,
      settings: { temperature: 0.2, maxSteps: 4, contextSize: 4096, topP: 0.9, topK: 40, seed: null, maxTokens: 0 },
    });
    expect(payload.chats[0].messages).toHaveLength(2);
    expect(payload.chats[0].messages[1].content).toBe("Saved reply");
  });

  test("restores chats and settings and makes a safety backup first", () => {
    const { chatId, backupName } = seed();
    const store = getChatStore();
    store.remove(chatId);
    store.create({ title: "Temporary chat" });
    setProviderOption("llamacpp", "url", "http://127.0.0.1:9999");
    resetChatStoreForTests();

    const result = restoreBackup(backupName);
    expect(result.ok).toBe(true);
    expect(result.chats).toBe(1);
    expect(result.backup).toBe(backupName);
    expect(result.safetyBackup).toMatch(/^backup-/);

    const restored = getChatStore().get(chatId);
    expect(restored).not.toBeNull();
    expect(restored!.title).toBe("Keep me");
    expect(restored!.messages).toHaveLength(2);
    expect(restored!.settings.contextSize).toBe(4096);
    expect(restored!.workspace).toBe(workspaceDir);
    expect(getChatStore().list()).toHaveLength(1);
    expect(getConfig().providerOptions.llamacpp).toEqual({ url: "http://127.0.0.1:8081" });

    const safety = listBackups().find((backup) => backup.name === result.safetyBackup)!;
    expect(safety.valid).toBe(true);
    expect(safety.reason).toBe("before-restore");
    expect(safety.chatCount).toBe(1);
    const safetyPayload = JSON.parse(readBackupText(result.safetyBackup).content);
    expect(safetyPayload.chats[0].title).toBe("Temporary chat");
    expect(safetyPayload.config.providerOptions.llamacpp.url).toBe("http://127.0.0.1:9999");

    // The restored config does not bring the stripped token back.
    const restoredHf = getConfig().providerOptions.huggingface as Record<string, unknown> | undefined;
    expect(restoredHf?.token).toBeUndefined();
  });

  test("validates backup names and rejects bad files", () => {
    seed();
    for (const bad of ["../evil.json", "backup-../x.json", "other.json", "backup-x.txt", "", 42]) {
      let failed: unknown = null;
      try {
        deleteBackup(bad);
      } catch (error) {
        failed = error;
      }
      expect(failed).toBeInstanceOf(BackupError);
      expect((failed as BackupError).status).toBe(400);
    }

    let missing: unknown = null;
    try {
      restoreBackup("backup-missing.json");
    } catch (error) {
      missing = error;
    }
    expect(missing).toBeInstanceOf(BackupError);
    expect((missing as BackupError).status).toBe(404);

    const name = "backup-not-json.json";
    writeFileSync(`${backupsDir()}/${name}`, "not json at all");
    let bad: unknown = null;
    try {
      restoreBackup(name);
    } catch (error) {
      bad = error;
    }
    expect(bad).toBeInstanceOf(BackupError);
    expect((bad as BackupError).message).toContain("not valid JSON");
    expect(listBackups().find((backup) => backup.name === name)!.valid).toBe(false);

    const other = "backup-other-app.json";
    writeFileSync(`${backupsDir()}/${other}`, JSON.stringify({ format: "something-else", chats: [], config: {} }));
    let wrongFormat: unknown = null;
    try {
      restoreBackup(other);
    } catch (error) {
      wrongFormat = error;
    }
    expect(wrongFormat).toBeInstanceOf(BackupError);
    expect((wrongFormat as BackupError).message).toContain("not a Hydra LLM Studio backup");

    const newer = "backup-newer.json";
    writeFileSync(
      `${backupsDir()}/${newer}`,
      JSON.stringify({ format: "hydrallmstudio-backup", version: 99, chats: [], config: {} }),
    );
    let tooNew: unknown = null;
    try {
      restoreBackup(newer);
    } catch (error) {
      tooNew = error;
    }
    expect(tooNew).toBeInstanceOf(BackupError);
    expect((tooNew as BackupError).message).toContain("newer version");
  });

  test("deletes backups and rotates to the newest 20", () => {
    const { backupName } = seed();
    expect(deleteBackup(backupName)).toEqual({ ok: true, name: backupName });
    expect(existsSync(`${backupsDir()}/${backupName}`)).toBe(false);
    expect(listBackups()).toEqual([]);

    for (let index = 0; index < MAX_BACKUPS + 3; index += 1) createBackup(`bulk-${index}`);
    const backups = listBackups();
    expect(backups).toHaveLength(MAX_BACKUPS);
    const files = readdirSync(backupsDir()).filter((name) => name.startsWith("backup-"));
    expect(files).toHaveLength(MAX_BACKUPS);
    expect(backups.some((backup) => backup.reason === "bulk-0")).toBe(false);
    expect(backups.some((backup) => backup.reason === `bulk-${MAX_BACKUPS + 2}`)).toBe(true);

    // A backup name that only exists as a corrupt file can still be deleted.
    const junkPath = `${backupsDir()}/backup-junk.json`;
    writeFileSync(junkPath, "junk");
    expect(deleteBackup("backup-junk.json").ok).toBe(true);
    expect(existsSync(junkPath)).toBe(false);
  });
});

describe("backup routes", () => {
  test("create, list, download, restore and delete over HTTP", async () => {
    const { chatId } = seed();
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp() });
    const base = `http://127.0.0.1:${server.port}`;
    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    try {
      const badBody = await post("/api/backups", { nope: 1 });
      expect(badBody.status).toBe(400);

      const created = await post("/api/backups", { reason: "before-update" });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as any;
      expect(createdBody.backup.valid).toBe(true);
      expect(createdBody.backup.reason).toBe("before-update");
      const name: string = createdBody.backup.name;

      const listed = (await (await fetch(`${base}/api/backups`)).json()) as any;
      expect(listed.backups.some((backup: any) => backup.name === name)).toBe(true);

      const download = await fetch(`${base}/api/backups/${encodeURIComponent(name)}/download`);
      expect(download.status).toBe(200);
      expect(download.headers.get("content-type")).toContain("application/json");
      expect(download.headers.get("content-disposition")).toContain("attachment");
      expect(download.headers.get("x-content-type-options")).toBe("nosniff");
      const text = await download.text();
      expect(text).toContain("hydrallmstudio-backup");
      expect(text).not.toContain("hf_supersecret");

      getChatStore().remove(chatId);
      const restored = await post(`/api/backups/${encodeURIComponent(name)}/restore`, {});
      expect(restored.status).toBe(200);
      const restoredBody = (await restored.json()) as any;
      expect(restoredBody.ok).toBe(true);
      expect(restoredBody.chats).toBe(1);
      expect(getChatStore().get(chatId)).not.toBeNull();

      const deleted = await fetch(`${base}/api/backups/${encodeURIComponent(name)}`, { method: "DELETE" });
      expect(deleted.status).toBe(200);
      expect((await (await fetch(`${base}/api/backups/${encodeURIComponent(name)}/download`)).status)).toBe(404);
    } finally {
      server.stop(true);
    }
  });
});
