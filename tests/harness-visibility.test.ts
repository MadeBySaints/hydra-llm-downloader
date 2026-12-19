import { describe, expect, test } from "bun:test";
import {
  HARNESS_DEFINITIONS,
  computeVisibility,
  dirnameHost,
  hostOsToKey,
  isPathInsideHostFolder,
  getOllamaStatus,
  parseOllamaTags,
  quotePosix,
  quotePowerShell,
  suggestOllamaName,
  type OllamaStatus,
  type VisibilityState,
} from "../src/harness/harnesses.ts";
import type { ScannedModel } from "../src/harness/scan.ts";

function model(overrides: Partial<ScannedModel> = {}): ScannedModel {
  return {
    key: "huggingface:/data/huggingface/org/demo/demo-Q4_K_M.gguf",
    name: "org/demo-Q4_K_M",
    file: "demo-Q4_K_M.gguf",
    provider: "huggingface",
    quant: "Q4_K_M",
    sizeBytes: 1000,
    path: "/data/huggingface/org/demo/demo-Q4_K_M.gguf",
    hostPath: "C:\\Users\\me\\models\\demo-Q4_K_M.gguf",
    persistent: true,
    isMmproj: false,
    sourceRepo: "org/demo",
    revision: "main",
    license: "mit",
    sha256: null,
    verified: true,
    modifiedAt: null,
    ...overrides,
  };
}

function stateFor(visibilities: ReturnType<typeof computeVisibility>, harnessId: string): VisibilityState {
  const found = visibilities.find((item) => item.harnessId === harnessId);
  if (!found) throw new Error(`missing harness ${harnessId}`);
  return found.state;
}

const reachableWith = (models: string[]): OllamaStatus => ({
  reachable: true,
  url: "http://127.0.0.1:11434",
  models,
});

describe("harness helper functions", () => {
  test("hostOsToKey maps host OS names", () => {
    expect(hostOsToKey("Windows 11")).toBe("windows");
    expect(hostOsToKey("macOS 15")).toBe("macos");
    expect(hostOsToKey("Darwin")).toBe("macos");
    expect(hostOsToKey("Ubuntu 24.04 Linux")).toBe("linux");
    expect(hostOsToKey("Ubuntu 24.04")).toBe("linux");
    expect(hostOsToKey("Debian 12")).toBe("linux");
    expect(hostOsToKey("Fedora 41")).toBe("linux");
    expect(hostOsToKey("Arch Linux")).toBe("linux");
    expect(hostOsToKey("")).toBeNull();
    expect(hostOsToKey("Unknown")).toBeNull();
  });

  test("suggestOllamaName makes a safe name with the quant", () => {
    expect(suggestOllamaName({ name: "org/demo-Q4_K_M", file: "x.gguf", quant: "Q4_K_M" })).toBe("hydra-demo-q4-k-m");
    expect(suggestOllamaName({ name: "My Model", file: "my-model-Q8_0.gguf", quant: "Q8_0" })).toBe("hydra-my-model-q8-0");
    expect(suggestOllamaName({ name: "model", file: "model.gguf", quant: null })).toBe("hydra-model");
    expect(suggestOllamaName({ name: "!!!", file: "x.gguf", quant: null })).toBe("hydra-model");
  });

  test("shell quoting, dirname and folder matching helpers", () => {
    expect(quotePosix("a'b c")).toBe("'a'\\''b c'");
    expect(quotePowerShell("a'b c")).toBe("'a''b c'");
    expect(dirnameHost("C:\\Users\\me\\models\\a.gguf")).toBe("C:\\Users\\me\\models");
    expect(dirnameHost("/data/models/a.gguf")).toBe("/data/models");
    expect(dirnameHost("C:/models/a.gguf")).toBe("C:/models");
    expect(dirnameHost("file.gguf")).toBe("file.gguf");

    expect(isPathInsideHostFolder("C:\\Users\\me\\.lmstudio\\models\\x\\a.gguf", "C:/Users/me/.lmstudio/models")).toBe(true);
    expect(isPathInsideHostFolder("C:/Users/me/.lmstudio/models2/a.gguf", "C:/Users/me/.lmstudio/models")).toBe(false);
    expect(isPathInsideHostFolder("C:/any/a.gguf", "")).toBe(false);
  });

  test("getOllamaStatus reads /api/tags and never throws", async () => {
    const Json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const reachable = await getOllamaStatus({
      url: "http://ollama.test",
      fetchImpl: (async (input: string | URL | Request) => {
        expect(String(input)).toBe("http://ollama.test/api/tags");
        return Json({ models: [{ name: "hydra-demo-q4-k-m:latest" }, { model: "other:1b" }] });
      }) as typeof fetch,
    });
    expect(reachable).toEqual({
      reachable: true,
      url: "http://ollama.test",
      models: ["hydra-demo-q4-k-m:latest", "other:1b"],
    });

    const refused = await getOllamaStatus({
      url: "http://ollama.test",
      fetchImpl: (async () => Json({ error: "nope" }, 500)) as unknown as typeof fetch,
    });
    expect(refused.reachable).toBe(false);
    expect(refused.error).toContain("HTTP 500");

    const down = await getOllamaStatus({
      url: "http://ollama.test",
      fetchImpl: (async () => {
        throw new Error("connect ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    expect(down.reachable).toBe(false);
    expect(down.error).toContain("ECONNREFUSED");
  });

  test("parseOllamaTags reads names and model fields", () => {
    expect(parseOllamaTags({ models: [{ name: "a:1b" }, { model: "b:1b" }, { name: "a:1b" }, {}] })).toEqual([
      "a:1b",
      "b:1b",
    ]);
    expect(parseOllamaTags({})).toEqual([]);
    expect(parseOllamaTags(null)).toEqual([]);
  });
});

describe("computeVisibility", () => {
  test("always returns all harnesses in order", () => {
    const vis = computeVisibility(model());
    expect(vis.map((item) => item.harnessId)).toEqual(HARNESS_DEFINITIONS.map((def) => def.id));
    expect(vis).toHaveLength(7);
  });

  test("temporary files (not on host) are unavailable everywhere", () => {
    const vis = computeVisibility(model({ hostPath: null, persistent: false }));
    for (const item of vis) {
      expect(item.state).toBe("unavailable");
      expect(item.commands.windows).toBe("");
      expect(item.commands.linux).toBe("");
    }
  });

  test("llama.cpp is visible with copy-paste commands and handles mmproj", () => {
    const vis = computeVisibility(model());
    const llama = vis.find((item) => item.harnessId === "llamacpp")!;
    expect(llama.state).toBe("visible");
    expect(llama.commands.windows).toContain("llama-cli -m 'C:\\Users\\me\\models\\demo-Q4_K_M.gguf'");
    expect(llama.commands.linux).toContain("llama-server -m 'C:\\Users\\me\\models\\demo-Q4_K_M.gguf'");

    const linuxModel = model({ hostPath: "/home/me/models/demo-Q4_K_M.gguf" });
    const linuxVis = computeVisibility(linuxModel).find((item) => item.harnessId === "llamacpp")!;
    expect(linuxVis.commands.linux).not.toContain("--mmproj");
    expect(linuxVis.commands.linux).toContain("llama-server -m '/home/me/models/demo-Q4_K_M.gguf'");

    const mmproj = model({
      file: "mmproj-f16.gguf",
      isMmproj: true,
      hostPath: "/home/me/models/mmproj-f16.gguf",
    });
    const mmprojLlama = computeVisibility(mmproj).find((item) => item.harnessId === "llamacpp")!;
    expect(mmprojLlama.state).toBe("visible");
    expect(mmprojLlama.commands.linux).toContain("--mmproj '/home/me/models/mmproj-f16.gguf'");
  });

  test("Ollama needs import (action) unless a live check finds the model", () => {
    const noOllama = computeVisibility(model()).find((item) => item.harnessId === "ollama")!;
    expect(noOllama.state).toBe("action");
    expect(noOllama.reason).toContain("hydra-demo-q4-k-m");
    expect(noOllama.commands.linux).toContain("cat > Modelfile <<'EOF'");
    expect(noOllama.commands.linux).toContain("ollama create hydra-demo-q4-k-m -f Modelfile");
    expect(noOllama.commands.windows).toContain("Set-Content -Path Modelfile");
    expect(noOllama.commands.windows).toContain("ollama create hydra-demo-q4-k-m -f Modelfile");

    const unreachable = computeVisibility(model(), {
      ollama: { reachable: false, url: "http://127.0.0.1:11434", models: [] },
    });
    expect(stateFor(unreachable, "ollama")).toBe("action");

    const visible = computeVisibility(model(), {
      ollama: reachableWith(["hydra-demo-q4-k-m:latest", "other:1b"]),
    });
    const ollama = visible.find((item) => item.harnessId === "ollama")!;
    expect(ollama.state).toBe("visible");
    expect(ollama.commands.linux).toBe("ollama run hydra-demo-q4-k-m");

    const otherOnly = computeVisibility(model(), { ollama: reachableWith(["other:1b"]) });
    expect(stateFor(otherOnly, "ollama")).toBe("action");
  });

  test("app harnesses are visible inside their models folder and get link commands elsewhere", () => {
    const insideLmStudio = model({ hostPath: "C:\\Users\\me\\.lmstudio\\models\\org\\demo\\demo-Q4_K_M.gguf" });
    expect(stateFor(computeVisibility(insideLmStudio), "lmstudio")).toBe("visible");

    const insideJan = model({ hostPath: "/home/me/jan/models/demo.gguf" });
    expect(stateFor(computeVisibility(insideJan), "jan")).toBe("visible");

    const insideGpt4All = model({ hostPath: "C:\\Users\\me\\AppData\\Local\\nomic.ai\\GPT4All\\demo.gguf" });
    expect(stateFor(computeVisibility(insideGpt4All), "gpt4all")).toBe("visible");

    const elsewhere = computeVisibility(model({ hostPath: "/home/me/models/demo.gguf" }));
    const lmstudio = elsewhere.find((item) => item.harnessId === "lmstudio")!;
    expect(lmstudio.state).toBe("action");
    expect(lmstudio.commands.linux).toContain('ln -s \'/home/me/models\' "$HOME/.lmstudio/models/hydra-demo-q4-k-m"');
    expect(lmstudio.commands.windows).toContain("New-Item -ItemType Junction");
    expect(stateFor(elsewhere, "jan")).toBe("action");
    expect(stateFor(elsewhere, "gpt4all")).toBe("action");
    expect(stateFor(elsewhere, "textgen")).toBe("action");

    const override = computeVisibility(model({ hostPath: "D:/models/demo.gguf" }), {
      harnessFolders: { jan: "D:/models" },
    });
    expect(stateFor(override, "jan")).toBe("visible");
  });

  test("Transformers / vLLM checks the Hugging Face cache pattern", () => {
    const cache = model({ hostPath: "/home/me/.cache/huggingface/hub/models--org--demo/blob.gguf" });
    expect(stateFor(computeVisibility(cache), "transformers")).toBe("visible");

    const elsewhere = computeVisibility(model({ hostPath: "/home/me/models/demo.gguf" }));
    const transformers = elsewhere.find((item) => item.harnessId === "transformers")!;
    expect(transformers.state).toBe("action");
    expect(transformers.commands.linux).toContain("vllm serve '/home/me/models/demo.gguf'");
    expect(transformers.commands.linux).toContain("from_pretrained('/home/me/models', gguf_file='demo-Q4_K_M.gguf')");

    const mmproj = model({ isMmproj: true, file: "mmproj-f16.gguf", hostPath: "/home/me/models/mmproj-f16.gguf" });
    expect(stateFor(computeVisibility(mmproj), "transformers")).toBe("unavailable");
    expect(stateFor(computeVisibility(mmproj), "ollama")).toBe("unavailable");
  });
});
