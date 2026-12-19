import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { getConfig, resetConfigCache } from "../src/core/config.ts";

const originalEnv = {
  HYDRA_DATA_DIR: process.env.HYDRA_DATA_DIR,
  HYDRA_IN_DOCKER: process.env.HYDRA_IN_DOCKER,
  HYDRA_MOUNTS: process.env.HYDRA_MOUNTS,
  HYDRA_HOST_OS: process.env.HYDRA_HOST_OS,
  HYDRA_OLLAMA_URL: process.env.HYDRA_OLLAMA_URL,
};

let tempDir = "";
let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";

function restoreEnv(): void {
  for (const key of Object.keys(originalEnv) as Array<keyof typeof originalEnv>) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "hydra-harness-api-"));
  process.env.HYDRA_DATA_DIR = tempDir;
  process.env.HYDRA_IN_DOCKER = "0";
  delete process.env.HYDRA_MOUNTS;
  process.env.HYDRA_HOST_OS = "Windows 11";
  process.env.HYDRA_OLLAMA_URL = "http://127.0.0.1:1";
  resetConfigCache();

  const folders = getConfig().folders;
  mkdirSync(`${folders.huggingface}/org/demo`, { recursive: true });
  writeFileSync(`${folders.huggingface}/org/demo/demo-Q4_K_M.gguf`, Buffer.alloc(512, 1));
  writeFileSync(
    `${folders.huggingface}/org/demo/hydra-model.json`,
    JSON.stringify({
      provider: "huggingface",
      repo: "org/demo",
      revision: "main",
      model: "Demo Model",
      license: "mit",
      files: [{ path: "demo-Q4_K_M.gguf", size: 512, sha256: "c".repeat(64), verified: true }],
    }),
  );
  mkdirSync(folders.llamacpp, { recursive: true });
  writeFileSync(`${folders.llamacpp}/plain-Q8_0.gguf`, Buffer.alloc(256, 2));

  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: createApp() });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
  resetConfigCache();
  restoreEnv();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("GET /api/harness", () => {
  test("lists harnesses, host OS and scanned models with visibility", async () => {
    const response = await fetch(`${baseUrl}/api/harness`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;

    expect(body.inDocker).toBe(false);
    expect(body.hostOS).toBe("Windows 11");
    expect(body.defaultOS).toBe("windows");
    expect(body.harnesses).toHaveLength(7);
    expect(body.harnesses.map((item: any) => item.id)).toEqual([
      "llamacpp",
      "ollama",
      "lmstudio",
      "jan",
      "gpt4all",
      "textgen",
      "transformers",
    ]);
    expect(body.ollama).toEqual({ reachable: false, url: "http://127.0.0.1:1" });

    expect(body.models).toHaveLength(2);
    const demo = body.models.find((item: any) => item.file === "demo-Q4_K_M.gguf");
    expect(demo.name).toBe("Demo Model");
    expect(demo.provider).toBe("huggingface");
    expect(demo.quant).toBe("Q4_K_M");
    expect(demo.sourceRepo).toBe("org/demo");
    expect(demo.license).toBe("mit");
    expect(demo.verified).toBe(true);
    expect(demo.visibility).toHaveLength(7);
    expect(demo.visibility.every((item: any) => typeof item.state === "string" && typeof item.reason === "string")).toBe(true);

    const llama = demo.visibility.find((item: any) => item.harnessId === "llamacpp");
    expect(llama.state).toBe("visible");
    expect(llama.commands.windows).toContain("llama-cli -m");
    expect(llama.commands.linux).toContain("llama-server -m");

    const ollama = demo.visibility.find((item: any) => item.harnessId === "ollama");
    expect(ollama.state).toBe("action");
    expect(ollama.commands.windows).toContain("Set-Content -Path Modelfile");

    const plain = body.models.find((item: any) => item.file === "plain-Q8_0.gguf");
    expect(plain.provider).toBe("llamacpp");
    expect(plain.name).toBe("plain-Q8_0");
    expect(plain.sourceRepo).toBeNull();
  });
});
