/**
 * Pure helpers that describe a model without downloading it: which features
 * it supports, its parameter count, a rough Q4 file size and its public page.
 * Results are best-effort hints taken from model names, tags and metadata.
 */

export type ModelFeature = "tools" | "vision" | "reasoning" | "code" | "embeddings" | "audio";

export const MODEL_FEATURES: ModelFeature[] = ["tools", "vision", "reasoning", "code", "embeddings", "audio"];

export interface ModelFeatureInput {
  id: string;
  tags?: string[];
  pipelineTag?: string | null;
  capabilities?: string[];
  modalities?: string[];
}

const GIB = 1024 ** 3;

function tokensOf(values: Array<string | null | undefined>): string {
  return values
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim().toLowerCase())
    .join(" ");
}

/** Stable, ordered feature list for a model. Unknown input yields []. */
export function deriveModelFeatures(input: ModelFeatureInput): ModelFeature[] {
  const id = String(input.id ?? "").toLowerCase();
  const tags = (input.tags ?? []).filter((tag): tag is string => typeof tag === "string");
  const capabilities = (input.capabilities ?? []).filter((tag): tag is string => typeof tag === "string");
  const modalities = (input.modalities ?? []).filter((tag): tag is string => typeof tag === "string");
  const pipeline = typeof input.pipelineTag === "string" ? input.pipelineTag.toLowerCase() : "";
  const tagTokens = tokensOf([...tags, ...capabilities, ...modalities, pipeline]);

  const features: ModelFeature[] = [];
  const idHas = (pattern: string): boolean =>
    new RegExp(`(^|[-_/.\\s])(?:${pattern})(?=$|[-_/.\\s])`, "i").test(id);

  // Tools / function calling.
  if (
    /(^|\s)(tools?|tool[-_ ]?use|tool[-_ ]?calling|function[-_ ]?calling|tool_choice|agent)(\s|$)/i.test(tagTokens) ||
    idHas("tools?") ||
    idHas("tool[-_]?use") ||
    idHas("agent")
  ) {
    features.push("tools");
  }

  // Vision / multimodal input.
  const modalityVision = modalities.some((item) => /image|vision|visual/i.test(item));
  const tagVision = /(^|\s)(vision|image-text-to-text|multimodal|visual|image[-_ ]?text|mmproj|llava|vision-language)(\s|$)/i.test(tagTokens);
  const idVision = /(^|[-_/.])(vl|llava|vision|pixtral|internvl|moondream|minicpm-v|qwen[\w.-]*vl)(?=$|[-_/.])/i.test(id);
  if (modalityVision || tagVision || idVision) {
    features.push("vision");
  }

  // Reasoning / thinking models.
  const tagReasoning = /(^|\s)(reasoning|thinking|hybrid-thinking|chain-of-thought|reasoner)(\s|$)/i.test(tagTokens);
  const idReasoning =
    /(^|[-_/.])(deepseek-r1|r1|qwq|qwen3|magistral|gpt-oss|reasoning|reasoner|thinking|think|o1|o3|o4)(?=$|[-_/.])/i.test(id);
  if (tagReasoning || idReasoning) {
    features.push("reasoning");
  }

  // Coding models.
  const tagCode = /(^|\s)(code|code-generation|codegen|programming|code[-_ ]?interpreter)(\s|$)/i.test(tagTokens);
  const idCode = idHas("code|coder|codestral|devstral|starcoder|codegen");
  if (tagCode || idCode) {
    features.push("code");
  }

  // Embedding / reranker models (they normally cannot chat).
  const tagEmbeddings =
    pipeline === "feature-extraction" ||
    pipeline === "sentence-similarity" ||
    pipeline === "text-embedding" ||
    /(^|\s)(embedding|embeddings|sentence-transformers|sentence-similarity|feature-extraction|reranker)(\s|$)/i.test(tagTokens);
  const idEmbeddings = /(^|[-_/.])(embed|embedding|embeddings|bge|gte|minilm|e5|nomic-embed|text-embedding)(?=$|[-_/.])/i.test(id) ||
    /embed|sentence-transformers/i.test(id);
  if (tagEmbeddings || idEmbeddings) {
    features.push("embeddings");
  }

  // Speech and audio models.
  const tagAudio =
    pipeline === "automatic-speech-recognition" ||
    pipeline === "text-to-speech" ||
    pipeline === "audio-classification" ||
    /(^|\s)(audio|speech|whisper|tts|text-to-speech)(\s|$)/i.test(tagTokens);
  const idAudio = /(^|[-_/.])(whisper|audio|speech|tts)(?=$|[-_/.])/i.test(id);
  if (tagAudio || idAudio) {
    features.push("audio");
  }

  return MODEL_FEATURES.filter((feature) => features.includes(feature));
}

/**
 * Estimate the parameter count in billions from a model id or file name.
 * Examples: "Qwen3-8B" -> 8, "SmolLM2-360M" -> 0.36, "Mixtral-8x7B" -> 56.
 */
export function estimateParamsB(idInput: string): number | null {
  const id = String(idInput ?? "");
  if (!id.trim()) return null;

  const moe = /(?:^|[^A-Za-z0-9.])(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*B(?![A-Za-z0-9])/i.exec(id);
  if (moe) {
    const total = Number(moe[1]) * Number(moe[2]);
    if (Number.isFinite(total) && total > 0) return round2(total);
  }

  const pattern = /(?:^|[^A-Za-z0-9.])(\d+(?:\.\d+)?)\s*([BM])(?![A-Za-z0-9])/gi;
  let best: number | null = null;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(id)) !== null) {
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value <= 0) continue;
    const unit = match[2]!.toUpperCase();
    const billions = unit === "M" ? value / 1000 : value;
    if (best === null || billions > best) best = billions;
  }
  return best === null ? null : round2(best);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Rough file size in bytes for a quantisation, based on bytes per parameter. */
export function estimateModelSizeBytes(paramsB: number, quant?: string | null): number {
  if (!Number.isFinite(paramsB) || paramsB <= 0) return 0;
  const label = String(quant ?? "").toUpperCase();
  let bytesPerParam = 0.65;
  if (/Q8|8_0|Q8_0/.test(label)) bytesPerParam = 1.07;
  else if (/F32|FP32/.test(label)) bytesPerParam = 4.1;
  else if (/F16|BF16|FP16/.test(label)) bytesPerParam = 2.05;
  else if (/IQ1|Q1_/.test(label)) bytesPerParam = 0.3;
  else if (/IQ2|Q2_/.test(label)) bytesPerParam = 0.4;
  else if (/IQ3|Q3_/.test(label)) bytesPerParam = 0.5;
  else if (/Q6/.test(label)) bytesPerParam = 0.92;
  else if (/Q5/.test(label)) bytesPerParam = 0.78;
  else if (/MXFP4|IQ4|Q4/.test(label)) bytesPerParam = 0.65;
  return Math.round(paramsB * bytesPerParam * GIB);
}

function encodeIdPath(id: string): string {
  return id
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

/** Public page that serves the model on its provider site. */
export function modelPageUrl(provider: string, idInput: string): string {
  const id = String(idInput ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!id) return "";
  const key = String(provider ?? "").toLowerCase();
  if (key === "huggingface" || key === "hf") return `https://huggingface.co/${encodeIdPath(id)}`;
  if (key === "modelscope" || key === "ms") return `https://modelscope.cn/models/${encodeIdPath(id)}`;
  if (key === "ollama") return `https://ollama.com/library/${encodeURIComponent(id)}`;
  return "";
}

