/**
 * Online Ollama library browser. Ollama has no public JSON search API, so
 * this reads the public pages on ollama.com (search/library and tags) and
 * parses the model cards and tag rows. Results are cached for 5 minutes.
 */

import { deriveModelFeatures, modelPageUrl, type ModelFeature } from "./model-meta.ts";

export const OLLAMA_LIBRARY_DEFAULT_BASE = "https://ollama.com";
const CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_QUERY_CHARS = 100;
const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

export class OllamaLibraryError extends Error {
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = "OllamaLibraryError";
    this.status = status;
  }
}

export interface OllamaLibraryModel {
  /** Library model name, for example "qwen3". */
  name: string;
  description: string;
  pulls: number | null;
  pullLabel: string | null;
  tagsCount: number | null;
  capabilities: string[];
  sizes: string[];
  /** Public page on ollama.com. */
  pageUrl: string;
  /** Feature hints derived from capabilities, description and name. */
  features: ModelFeature[];
}

export interface OllamaLibraryTag {
  /** Full pull name, for example "qwen3:8b". */
  tag: string;
  label: string;
  sizeLabel: string | null;
  sizeBytes: number | null;
  context: string | null;
  digest: string | null;
}

export function ollamaLibraryBase(): string {
  const raw = process.env.HYDRA_OLLAMA_LIBRARY_URL?.trim();
  if (raw) return raw.replace(/\/+$/, "");
  return OLLAMA_LIBRARY_DEFAULT_BASE;
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _match;
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _match;
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_match, name: string) => {
      switch (name) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        case "nbsp":
          return " ";
        default:
          return _match;
      }
    });
}

export function stripHtml(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Parse size labels such as "523MB", "5.2GB", "1.4GB" or "120B". */
export function parseSizeLabel(label: string | null | undefined): number | null {
  if (!label) return null;
  const match = /^\s*([\d.]+)\s*([KMGT]?)(I?B)\s*$/i.exec(label);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2].toUpperCase();
  const power = unit === "K" ? 1 : unit === "M" ? 2 : unit === "G" ? 3 : unit === "T" ? 4 : 0;
  return Math.round(value * 1024 ** power);
}

function parsePulls(raw: string | undefined): { pulls: number | null; label: string | null } {
  if (!raw) return { pulls: null, label: null };
  const labelMatch = /<span[^>]*>\s*([\d.]+[KMB]?)\s*<\/span>/.exec(raw);
  const countMatch = /title="([\d,]+)\s+downloads?"/.exec(raw);
  let pulls: number | null = null;
  if (countMatch) {
    const parsed = Number(countMatch[1]!.replace(/,/g, ""));
    if (Number.isFinite(parsed)) pulls = parsed;
  }
  const label = labelMatch ? decodeHtmlEntities(labelMatch[1]!.trim()) : null;
  return { pulls, label };
}

/** Turn a compact count label such as "122M" or "1.2B" into a number. */
function countFromLabel(label: string): number | null {
  const match = /^([\d.]+)\s*([KMB]?)$/i.exec(label.trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = match[2]!.toUpperCase();
  const power = unit === "K" ? 3 : unit === "M" ? 6 : unit === "B" ? 9 : 0;
  return Math.round(value * 10 ** power);
}

/** Parse a search or library page into model cards. */
export function parseOllamaSearchHtml(html: string): OllamaLibraryModel[] {
  const models: OllamaLibraryModel[] = [];
  const seen = new Set<string>();
  if (typeof html !== "string") return models;

  const anchorPattern = /<a\b[^>]*href="\/library\/([A-Za-z0-9][A-Za-z0-9._-]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(html)) !== null) {
    const name = match[1]!;
    const block = match[2]!;
    if (seen.has(name)) continue;
    seen.add(name);

    const titleMatch = /<(?:h2|div)\b[^>]*\btitle="([^"]+)"/i.exec(block);
    const title = titleMatch ? decodeHtmlEntities(titleMatch[1]!) : name;
    const descriptionMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const description = descriptionMatch ? stripHtml(descriptionMatch[1]!) : "";
    const plain = stripHtml(block);

    // Older markup wraps the count in a title attribute; the live site prints
    // "122M Pulls" and "93 Tags" as plain text.
    const pullsMatch = /title="([\d,]+)\s+downloads?"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/i.exec(block);
    let { pulls, label } = parsePulls(pullsMatch ? pullsMatch[0] : undefined);
    if (pulls === null && label === null) {
      const plainPulls = /(\d[\d.,]*\s?[KMB]?)\s+Pulls\b/i.exec(plain);
      if (plainPulls) {
        label = plainPulls[1]!.replace(/[,\s]+/g, "");
        pulls = countFromLabel(label);
      }
    }
    let tagsCount: number | null = null;
    const tagsMatch = /(\d[\d,]*)\s+Tags?\b/i.exec(plain);
    if (tagsMatch) {
      const parsedTags = Number(tagsMatch[1]!.replace(/,/g, ""));
      if (Number.isFinite(parsedTags)) tagsCount = parsedTags;
    }

    const capabilities: string[] = [];
    const capabilityPattern = /rounded-md bg-indigo-50[^>]*>([^<]+)</gi;
    let cap: RegExpExecArray | null;
    while ((cap = capabilityPattern.exec(block)) !== null) {
      const value = decodeHtmlEntities(cap[1]!.trim());
      if (value && !capabilities.includes(value)) capabilities.push(value);
    }

    const sizes: string[] = [];
    const sizePattern = /rounded-md bg-\[#ddf4ff\][^>]*>([^<]+)</gi;
    let size: RegExpExecArray | null;
    while ((size = sizePattern.exec(block)) !== null) {
      const value = decodeHtmlEntities(size[1]!.trim());
      if (value && !sizes.includes(value)) sizes.push(value);
    }

    models.push({
      name: title || name,
      description,
      pulls,
      pullLabel: label,
      tagsCount,
      capabilities,
      sizes,
      pageUrl: modelPageUrl("ollama", name),
      features: deriveModelFeatures({ id: name, tags: [description, ...capabilities] }),
    });
  }
  return models;
}

/** Parse a tags page for one library model. */
export function parseOllamaTagsHtml(html: string, model: string): OllamaLibraryTag[] {
  const tags: OllamaLibraryTag[] = [];
  const byTag = new Map<string, OllamaLibraryTag>();
  if (typeof html !== "string" || !SLUG_PATTERN.test(model)) return tags;

  const anchorPattern = /<a\b[^>]*href="\/library\/([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(html)) !== null) {
    const href = decodeHtmlEntities(match[1]!).trim();
    let tag = href;
    if (href === model) tag = `${model}:latest`;
    if (!tag.startsWith(`${model}:`)) continue;
    const label = tag.slice(model.length + 1);
    if (!label) continue;

    const block = match[2]!;
    const text = stripHtml(block);
    const detailMatch = /(\d[\d.]*\s*[KMGT]?B)\s*•\s*([\d.]+[KM]?)\s*context/i.exec(text);
    const sizeLabel = detailMatch ? detailMatch[1]!.replace(/\s+/g, "") : null;
    const context = detailMatch ? `${detailMatch[2]} tokens` : null;
    const digestMatch = /font-mono[^>]*>\s*([0-9a-f]{8,16})\s*</i.exec(block);
    const digest = digestMatch ? digestMatch[1]! : null;

    // The page has a short link (often before the tag rows) plus a detailed
    // card for the same tag. Fill missing fields instead of skipping the card.
    const existing = byTag.get(tag);
    if (existing) {
      if (!existing.sizeLabel && sizeLabel) {
        existing.sizeLabel = sizeLabel;
        existing.sizeBytes = parseSizeLabel(sizeLabel);
      }
      if (!existing.context && context) existing.context = context;
      if (!existing.digest && digest) existing.digest = digest;
      continue;
    }
    const entry: OllamaLibraryTag = {
      tag,
      label,
      sizeLabel,
      sizeBytes: parseSizeLabel(sizeLabel),
      context,
      digest,
    };
    byTag.set(tag, entry);
    tags.push(entry);
  }
  return tags;
}

interface CacheEntry {
  expires: number;
  value: unknown;
}

const cache = new Map<string, CacheEntry>();

export function clearOllamaLibraryCacheForTests(): void {
  cache.clear();
}

async function fetchLibraryHtml(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "hydrallmstudio/0.2 (local model browser)",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });
  } catch {
    throw new OllamaLibraryError(`Could not reach the Ollama library at ${ollamaLibraryBase()}. Check your internet connection and try again.`, 502);
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    throw new OllamaLibraryError("Model not found on ollama.com.", 404);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OllamaLibraryError(`The Ollama library answered HTTP ${response.status}. Try again in a moment.`, 502);
  }
  return response.text();
}

async function cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value as T;
  const value = await loader();
  cache.set(key, { expires: now + CACHE_TTL_MS, value });
  if (cache.size > 100) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].expires - b[1].expires)[0];
    if (oldest) cache.delete(oldest[0]);
  }
  return value;
}

export interface OllamaSearchOptions {
  sort?: "popular" | "newest";
  fetchImpl?: typeof fetch;
}

export async function searchOllamaLibrary(queryInput: unknown, options: OllamaSearchOptions = {}): Promise<OllamaLibraryModel[]> {
  const query = typeof queryInput === "string" ? queryInput.trim().slice(0, MAX_QUERY_CHARS) : "";
  const sort = options.sort === "newest" ? "newest" : "popular";
  const base = ollamaLibraryBase();
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  params.set("o", sort);
  const url = query ? `${base}/search?${params.toString()}` : `${base}/library?${params.toString()}`;
  return cached(`search:${url}`, async () => {
    const html = await fetchLibraryHtml(url, options.fetchImpl);
    return parseOllamaSearchHtml(html);
  });
}

export async function getOllamaLibraryTags(nameInput: unknown, options: { fetchImpl?: typeof fetch } = {}): Promise<OllamaLibraryTag[]> {
  if (typeof nameInput !== "string" || !SLUG_PATTERN.test(nameInput.trim())) {
    throw new OllamaLibraryError("Invalid Ollama model name. Use a library model name like qwen3.", 400);
  }
  const name = nameInput.trim();
  const url = `${ollamaLibraryBase()}/library/${encodeURIComponent(name)}/tags`;
  return cached(`tags:${url}`, async () => {
    const html = await fetchLibraryHtml(url, options.fetchImpl);
    const tags = parseOllamaTagsHtml(html, name);
    if (tags.length === 0) throw new OllamaLibraryError(`No tags found for ${name} on ollama.com.`, 404);
    return tags;
  });
}
