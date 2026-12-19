import { describe, expect, test } from "bun:test";
import {
  deriveModelFeatures,
  estimateModelSizeBytes,
  estimateParamsB,
  modelPageUrl,
} from "../src/providers/model-meta.ts";

const GIB = 1024 ** 3;

describe("deriveModelFeatures", () => {
  test("reads tools, vision, reasoning, code, embeddings and audio from tags and names", () => {
    expect(deriveModelFeatures({ id: "org/demo-tools", capabilities: ["tools", "thinking"] })).toEqual([
      "tools",
      "reasoning",
    ]);
    expect(deriveModelFeatures({ id: "org/llava-vision-7b", tags: ["vision"] })).toEqual(["vision"]);
    expect(
      deriveModelFeatures({
        id: "org/model",
        pipelineTag: "image-text-to-text",
        modalities: ["text", "image"],
      }),
    ).toEqual(["vision"]);
    expect(deriveModelFeatures({ id: "org/codestral-22b" })).toEqual(["code"]);
    expect(
      deriveModelFeatures({
        id: "BAAI/bge-small-en-v1.5",
        tags: ["sentence-transformers"],
        pipelineTag: "feature-extraction",
      }),
    ).toEqual(["embeddings"]);
    expect(deriveModelFeatures({ id: "openai/whisper-large-v3", tags: ["audio"] })).toEqual(["audio"]);
    expect(deriveModelFeatures({ id: "Qwen/Qwen3-8B-GGUF", pipelineTag: "text-generation" })).toEqual(["reasoning"]);
    expect(deriveModelFeatures({ id: "org/plain" })).toEqual([]);
  });

  test("keeps a stable feature order and ignores unrelated words", () => {
    expect(deriveModelFeatures({ id: "org/qwen3-coder-tools", tags: ["vision", "tools"] })).toEqual([
      "tools",
      "vision",
      "reasoning",
      "code",
    ]);
    expect(deriveModelFeatures({ id: "org/encoder-model", tags: ["text-generation"] })).toEqual([]);
    expect(deriveModelFeatures({ id: "org/gemma-4-12b-it" })).toEqual([]);
  });
});

describe("estimateParamsB", () => {
  test("parses common parameter labels", () => {
    expect(estimateParamsB("Qwen/Qwen3-8B-GGUF")).toBe(8);
    expect(estimateParamsB("HuggingFaceTB/SmolLM2-360M-Instruct-GGUF")).toBe(0.36);
    expect(estimateParamsB("Qwen3-30B-A3B")).toBe(30);
    expect(estimateParamsB("Mixtral-8x7B-Instruct")).toBe(56);
    expect(estimateParamsB("Llama-3.3-70B")).toBe(70);
    expect(estimateParamsB("gpt-oss-20b")).toBe(20);
    expect(estimateParamsB("gemma-4-12b-it")).toBe(12);
    expect(estimateParamsB("tinyllama-1.1b")).toBe(1.1);
  });

  test("ignores quant labels and missing sizes", () => {
    expect(estimateParamsB("model-Q4_K_M.gguf")).toBeNull();
    expect(estimateParamsB("model-Q8_0.gguf")).toBeNull();
    expect(estimateParamsB("llama3.2")).toBeNull();
    expect(estimateParamsB("")).toBeNull();
  });
});

describe("estimateModelSizeBytes", () => {
  test("uses Q4 as the default and scales with quant labels", () => {
    expect(estimateModelSizeBytes(8)).toBe(Math.round(8 * 0.65 * GIB));
    expect(estimateModelSizeBytes(8, "Q4_K_M")).toBe(Math.round(8 * 0.65 * GIB));
    expect(estimateModelSizeBytes(8, "Q8_0")).toBe(Math.round(8 * 1.07 * GIB));
    expect(estimateModelSizeBytes(8, "F16")).toBe(Math.round(8 * 2.05 * GIB));
    expect(estimateModelSizeBytes(8, "Q8_0")).toBeGreaterThan(estimateModelSizeBytes(8, "Q4_K_M"));
    expect(estimateModelSizeBytes(8, "F16")).toBeGreaterThan(estimateModelSizeBytes(8, "Q8_0"));
    expect(estimateModelSizeBytes(0)).toBe(0);
    expect(estimateModelSizeBytes(-1)).toBe(0);
  });
});

describe("modelPageUrl", () => {
  test("builds provider page links", () => {
    expect(modelPageUrl("huggingface", "Qwen/Qwen3-8B-GGUF")).toBe("https://huggingface.co/Qwen/Qwen3-8B-GGUF");
    expect(modelPageUrl("modelscope", "Qwen/Qwen3-8B-GGUF")).toBe("https://modelscope.cn/models/Qwen/Qwen3-8B-GGUF");
    expect(modelPageUrl("ollama", "qwen3")).toBe("https://ollama.com/library/qwen3");
    expect(modelPageUrl("unknown", "x")).toBe("");
    expect(modelPageUrl("huggingface", "")).toBe("");
  });
});
