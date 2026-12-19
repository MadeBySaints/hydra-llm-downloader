import type { SystemInfo } from "./probe.ts";

/**
 * System-aware model suggestions. Uses a curated catalog of GGUF models on
 * Hugging Face (repo, file names and sizes checked against the Hugging Face
 * API) and scores each one against the machine's usable memory and free disk.
 *
 * Fit rule (PLAN.md): needed memory = file size x 1.1 (context cache and
 * overhead). Labels: Great <= 60%, Fits <= 90%, Tight <= 100%, Too large when
 * above 100% or when the disk does not have enough free space.
 */

export const GIB = 1024 ** 3;
export const FIT_OVERHEAD = 1.1;

export type FitRating = "great" | "fits" | "tight" | "too-large";

export interface CatalogModel {
  id: string;
  repo: string;
  name: string;
  quant: string;
  /** Repo-relative GGUF files that make up the model (some models are split into parts). */
  files: string[];
  /** Total bytes of all files. */
  sizeBytes: number;
  paramsB: number;
  license: string;
  summary: string;
}

export const MODEL_CATALOG: CatalogModel[] = [
  {
    id: "smollm2-360m",
    repo: "HuggingFaceTB/SmolLM2-360M-Instruct-GGUF",
    name: "SmolLM2 360M Instruct",
    quant: "Q8_0",
    files: ["smollm2-360m-instruct-q8_0.gguf"],
    sizeBytes: 386_404_992,
    paramsB: 0.36,
    license: "apache-2.0",
    summary: "Very small instruct model for quick tests and light machines.",
  },
  {
    id: "ministral-3-3b",
    repo: "mistralai/Ministral-3-3B-Instruct-2512-GGUF",
    name: "Ministral 3 3B Instruct",
    quant: "Q4_K_M",
    files: ["Ministral-3-3B-Instruct-2512-Q4_K_M.gguf"],
    sizeBytes: 2_147_023_008,
    paramsB: 3,
    license: "apache-2.0",
    summary: "Compact 3B model with good everyday quality.",
  },
  {
    id: "phi-4-mini",
    repo: "unsloth/Phi-4-mini-instruct-GGUF",
    name: "Phi-4 mini Instruct",
    quant: "Q4_K_M",
    files: ["Phi-4-mini-instruct-Q4_K_M.gguf"],
    sizeBytes: 2_491_874_272,
    paramsB: 3.8,
    license: "mit",
    summary: "Fast 3.8B model with strong reasoning for its size.",
  },
  {
    id: "llama-3.1-8b",
    repo: "bartowski/Meta-Llama-3.1-8B-Instruct-GGUF",
    name: "Llama 3.1 8B Instruct",
    quant: "Q4_K_M",
    files: ["Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf"],
    sizeBytes: 4_920_739_232,
    paramsB: 8,
    license: "llama3.1",
    summary: "Popular 8B general instruct model.",
  },
  {
    id: "deepseek-r1-8b",
    repo: "unsloth/DeepSeek-R1-Distill-Llama-8B-GGUF",
    name: "DeepSeek R1 Distill Llama 8B",
    quant: "Q4_K_M",
    files: ["DeepSeek-R1-Distill-Llama-8B-Q4_K_M.gguf"],
    sizeBytes: 4_920_737_216,
    paramsB: 8,
    license: "llama3.1",
    summary: "8B reasoning model distilled from DeepSeek R1.",
  },
  {
    id: "gemma-4-12b",
    repo: "unsloth/gemma-4-12b-it-GGUF",
    name: "Gemma 4 12B IT",
    quant: "Q4_K_M",
    files: ["gemma-4-12b-it-Q4_K_M.gguf"],
    sizeBytes: 7_121_861_440,
    paramsB: 12,
    license: "apache-2.0",
    summary: "12B instruction model with stronger answers.",
  },
  {
    id: "gpt-oss-20b",
    repo: "ggml-org/gpt-oss-20b-GGUF",
    name: "GPT-OSS 20B",
    quant: "MXFP4",
    files: ["gpt-oss-20b-MXFP4.gguf"],
    sizeBytes: 12_109_566_624,
    paramsB: 20,
    license: "apache-2.0",
    summary: "Open-weight 20B mixture-of-experts model in MXFP4.",
  },
  {
    id: "mistral-small-24b",
    repo: "unsloth/Mistral-Small-3.2-24B-Instruct-2506-GGUF",
    name: "Mistral Small 3.2 24B Instruct",
    quant: "Q4_K_M",
    files: ["Mistral-Small-3.2-24B-Instruct-2506-Q4_K_M.gguf"],
    sizeBytes: 14_333_922_848,
    paramsB: 24,
    license: "apache-2.0",
    summary: "24B instruction model for workstations.",
  },
  {
    id: "qwen3.8-27b",
    repo: "unsloth/Qwen3.8-27B-GGUF",
    name: "Qwen3.8 27B",
    quant: "UD-Q4_K_M",
    files: ["Qwen3.8-27B-UD-Q4_K_M.gguf"],
    sizeBytes: 16_564_259_744,
    paramsB: 27,
    license: "apache-2.0",
    summary: "27B Qwen model with strong coding and reasoning.",
  },
  {
    id: "qwen4-35b-a3b",
    repo: "unsloth/Qwen4-35B-A3B-GGUF",
    name: "Qwen4 35B A3B",
    quant: "UD-Q4_K_M",
    files: [
      "UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf",
      "UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf",
    ],
    sizeBytes: 35_184_587_040,
    paramsB: 35,
    license: "apache-2.0",
    summary: "35B mixture-of-experts model with 3B active parameters. Needs a lot of memory but runs fast on it.",
  },
  {
    id: "llama-3.3-70b",
    repo: "bartowski/Llama-3.3-70B-Instruct-GGUF",
    name: "Llama 3.3 70B Instruct",
    quant: "Q4_K_M",
    files: ["Llama-3.3-70B-Instruct-Q4_K_M.gguf"],
    sizeBytes: 42_520_398_816,
    paramsB: 70,
    license: "llama3.3",
    summary: "70B instruct model for large-memory servers.",
  },
];

export interface UsableMemory {
  memoryGB: number;
  source: "gpu" | "ram";
  label: string;
}

/**
 * Usable memory: VRAM of a GPU whose backend is not "cpu" (manual or measured),
 * otherwise total RAM. GPU backend "cpu" means the GPU cannot be used, so RAM
 * is used instead.
 */
export function usableMemory(system: SystemInfo): UsableMemory {
  const gpu = system.gpus.find((item) => item.backend !== "cpu" && item.vramGB > 0);
  if (gpu) {
    return { memoryGB: gpu.vramGB, source: "gpu", label: `${gpu.name} (${gpu.vramGB} GB VRAM)` };
  }
  return { memoryGB: system.ram.totalGB, source: "ram", label: `${system.ram.totalGB} GB RAM` };
}

export interface FitResult {
  rating: FitRating;
  ratingLabel: string;
  /** Needed memory as a percentage of usable memory (rounded to 0.1). */
  percentOfMemory: number | null;
  /** Needed memory in GB (size x 1.1, rounded to 0.1). */
  memoryNeededGB: number;
  /** True when the download folder does not have enough free space. */
  diskShort: boolean;
}

export function rateFit(sizeBytes: number, memoryGB: number, freeDiskGB: number): FitResult {
  // Use the unrounded need for thresholds and percentages; round only the output.
  const neededGB = (sizeBytes * FIT_OVERHEAD) / GIB;
  const percent = memoryGB > 0 ? round1((neededGB / memoryGB) * 100) : null;
  // Disk is checked with the same 10% headroom. Unknown disk (0) is not treated as short.
  const diskShort = freeDiskGB > 0 && freeDiskGB < neededGB;
  let rating: FitRating;
  if (diskShort || percent === null || percent > 100) rating = "too-large";
  else if (percent <= 60) rating = "great";
  else if (percent <= 90) rating = "fits";
  else rating = "tight";
  return { rating, ratingLabel: RATING_LABELS[rating], percentOfMemory: percent, memoryNeededGB: round1(neededGB), diskShort };
}

export const RATING_LABELS: Record<FitRating, string> = {
  great: "Great",
  fits: "Fits",
  tight: "Tight",
  "too-large": "Too large",
};

const RATING_ORDER: Record<FitRating, number> = { great: 0, fits: 1, tight: 2, "too-large": 3 };

export interface ModelSuggestion extends CatalogModel {
  sizeGB: number;
  memoryNeededGB: number;
  percentOfMemory: number | null;
  rating: FitRating;
  ratingLabel: string;
  diskShort: boolean;
}

export interface SuggestionsResult {
  system: {
    usableMemoryGB: number;
    memorySource: "gpu" | "ram";
    memoryLabel: string;
    ramGB: number;
    freeDiskGB: number;
    diskTotalGB: number;
    inDocker: boolean;
    hostOS: string;
    overridesApplied: string[];
  };
  suggestions: ModelSuggestion[];
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Score every catalog model against the machine and sort the best matches first. */
export function recommendModels(system: SystemInfo): SuggestionsResult {
  const memory = usableMemory(system);
  const freeDiskGB = system.disk.freeGB;
  const scored: ModelSuggestion[] = MODEL_CATALOG.map((model) => {
    const fit = rateFit(model.sizeBytes, memory.memoryGB, freeDiskGB);
    return {
      ...model,
      files: [...model.files],
      sizeGB: round1(model.sizeBytes / GIB),
      memoryNeededGB: fit.memoryNeededGB,
      percentOfMemory: fit.percentOfMemory,
      rating: fit.rating,
      ratingLabel: fit.ratingLabel,
      diskShort: fit.diskShort,
    };
  });

  scored.sort((a, b) => {
    const byRating = RATING_ORDER[a.rating] - RATING_ORDER[b.rating];
    if (byRating !== 0) return byRating;
    // For models that fit: the largest good match first. For too-large models:
    // the closest to fitting first.
    if (a.rating === "too-large") return a.sizeBytes - b.sizeBytes;
    return b.sizeBytes - a.sizeBytes;
  });

  return {
    system: {
      usableMemoryGB: memory.memoryGB,
      memorySource: memory.source,
      memoryLabel: memory.label,
      ramGB: system.ram.totalGB,
      freeDiskGB,
      diskTotalGB: system.disk.totalGB,
      inDocker: system.inDocker,
      hostOS: system.hostOS,
      overridesApplied: [...system.overridesApplied],
    },
    suggestions: scored,
  };
}
