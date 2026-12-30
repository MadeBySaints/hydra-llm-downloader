// Persistent app log. Mirrors console output to a size-capped file so the app
// can run with no visible console window and still keep a record of startup
// messages and errors. Logging must never break the server.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { getDataDir, joinPosix } from "./config.ts";

export const APP_LOG_MAX_BYTES = 256 * 1024;
export const APP_LOG_MAX_LINE_CHARS = 8000;

type LogMethod = "log" | "warn" | "error";
type LogFunction = (...args: unknown[]) => void;

export interface AppLogOptions {
  /** File to append to. Defaults to <data dir>/app.log. */
  logPath?: string;
  /** Cap for the file size. Newer entries are kept. */
  maxBytes?: number;
  now?: () => Date;
  /** Console object to patch. Defaults to the global console. */
  target?: Pick<Console, LogMethod>;
}

export interface AppLogHandle {
  logPath: string;
  maxBytes: number;
  /** Restore the console methods that installAppLog replaced. */
  close: () => void;
}

/** Turn one console argument into readable text without throwing. */
export function formatLogValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (typeof value === "symbol") return String(value);
  if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
  try {
    const json = JSON.stringify(value);
    if (typeof json === "string") return json;
  } catch {
    // fall through to String()
  }
  try {
    return String(value);
  } catch {
    return "[unprintable]";
  }
}

/** One timestamped log line for a console call. */
export function formatLogLine(args: unknown[], timestamp: Date): string {
  let text = args.map(formatLogValue).join(" ");
  if (text.length > APP_LOG_MAX_LINE_CHARS) text = `${text.slice(0, APP_LOG_MAX_LINE_CHARS)}...`;
  return `${timestamp.toISOString()} ${text}`;
}

/** Append one line to the app log, keeping the file under maxBytes. Never throws. */
export function appendAppLogLine(logPath: string, line: string, maxBytes: number = APP_LOG_MAX_BYTES): void {
  try {
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    let existing = "";
    try {
      existing = readFileSync(logPath, "utf8");
    } catch {
      existing = "";
    }
    const entry = line.endsWith("\n") ? line : `${line}\n`;
    let content = existing + entry;
    const cap = Math.max(1, Math.trunc(maxBytes));
    const size = Buffer.byteLength(content, "utf8");
    if (size > cap) {
      const buffer = Buffer.from(content, "utf8");
      let tail = buffer.subarray(size - cap);
      // Keep complete lines only: drop the partial first line.
      const newline = tail.indexOf(0x0a);
      if (newline >= 0 && newline < tail.length - 1) tail = tail.subarray(newline + 1);
      content = tail.toString("utf8");
    }
    writeFileSync(logPath, content, { encoding: "utf8", mode: 0o600 });
  } catch {
    // A log write must never break the server (for example when the data folder is read-only).
  }
}

/**
 * Mirror console.log, console.warn and console.error into app.log. Call once,
 * early in server startup, before the first startup message.
 */
export function installAppLog(options: AppLogOptions = {}): AppLogHandle {
  const logPath = options.logPath ?? joinPosix(getDataDir(), "app.log");
  const maxBytes = Math.max(1024, Math.trunc(options.maxBytes ?? APP_LOG_MAX_BYTES));
  const now = options.now ?? (() => new Date());
  const target = options.target ?? console;
  const methods: LogMethod[] = ["log", "warn", "error"];
  const originals: Partial<Record<LogMethod, LogFunction>> = {};
  const writable = target as unknown as Record<LogMethod, LogFunction>;

  for (const method of methods) {
    const original = writable[method] as LogFunction;
    originals[method] = original;
    writable[method] = (...args: unknown[]) => {
      try {
        appendAppLogLine(logPath, formatLogLine(args, now()), maxBytes);
      } catch {
        // logging must never throw
      }
      original.apply(target, args);
    };
  }

  let closed = false;
  return {
    logPath,
    maxBytes,
    close: () => {
      if (closed) return;
      closed = true;
      for (const method of methods) {
        const original = originals[method];
        if (original) writable[method] = original;
      }
    },
  };
}
