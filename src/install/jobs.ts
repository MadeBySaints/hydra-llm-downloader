import { randomUUID } from "node:crypto";

/**
 * Install jobs run fixed, server-side commands (winget or install scripts) on
 * the user's computer and keep the latest output for polling.
 */

export const MAX_INSTALL_OUTPUT_CHARS = 60_000;
export const MAX_FINISHED_JOBS = 20;

export type InstallJobStatus = "running" | "done" | "error";

export interface InstallJob {
  id: string;
  tool: string;
  toolName: string;
  method: string;
  label: string;
  command: string;
  status: InstallJobStatus;
  exitCode: number | null;
  output: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface CommandResult {
  exitCode: number;
  error?: string;
}

export type CommandRunner = (argv: string[], onOutput: (chunk: string) => void) => Promise<CommandResult>;

/** Run a command with piped output. Never uses a shell: argv is passed as a fixed list. */
export const defaultCommandRunner: CommandRunner = async (argv, onOutput) => {
  try {
    const proc = Bun.spawn(argv, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    const read = async (stream: ReadableStream<Uint8Array> | null | undefined): Promise<void> => {
      if (!stream) return;
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length) onOutput(decoder.decode(value, { stream: true }));
        }
        const tail = decoder.decode();
        if (tail) onOutput(tail);
      } catch {
        // The process closed the pipe.
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }
    };
    await Promise.all([read(proc.stdout as ReadableStream<Uint8Array> | undefined), read(proc.stderr as ReadableStream<Uint8Array> | undefined)]);
    const exitCode = await proc.exited;
    return { exitCode };
  } catch (error) {
    return { exitCode: 1, error: error instanceof Error ? error.message : String(error) };
  }
};

export interface StartInstallJobInput {
  tool: string;
  toolName: string;
  method: string;
  label: string;
  command: string;
  argv: string[];
}

function cloneJob(job: InstallJob): InstallJob {
  return { ...job };
}

export class InstallJobManager {
  private readonly jobs = new Map<string, InstallJob>();
  private readonly order: string[] = [];
  private readonly runningTools = new Set<string>();

  constructor(private readonly runner: CommandRunner = defaultCommandRunner) {}

  start(input: StartInstallJobInput): InstallJob {
    const job: InstallJob = {
      id: randomUUID(),
      tool: input.tool,
      toolName: input.toolName,
      method: input.method,
      label: input.label,
      command: input.command,
      status: "running",
      exitCode: null,
      output: "",
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.jobs.set(job.id, job);
    this.order.push(job.id);
    this.runningTools.add(job.tool);

    const append = (chunk: string): void => {
      if (!chunk) return;
      const next = job.output + chunk;
      job.output = next.length > MAX_INSTALL_OUTPUT_CHARS ? next.slice(-MAX_INSTALL_OUTPUT_CHARS) : next;
    };

    void this.runner(input.argv, append)
      .then((result) => {
        if (result.error) append(`${job.output && !job.output.endsWith("\n") ? "\n" : ""}${result.error}\n`);
        job.exitCode = result.exitCode;
        job.status = result.exitCode === 0 ? "done" : "error";
        job.finishedAt = new Date().toISOString();
      })
      .catch((error: unknown) => {
        append(`\n${error instanceof Error ? error.message : String(error)}\n`);
        job.exitCode = 1;
        job.status = "error";
        job.finishedAt = new Date().toISOString();
      })
      .finally(() => {
        this.runningTools.delete(job.tool);
        this.prune();
      });

    return cloneJob(job);
  }

  private prune(): void {
    let finished = this.order.filter((id) => this.jobs.get(id)?.status !== "running").length;
    for (const id of [...this.order]) {
      if (finished <= MAX_FINISHED_JOBS) break;
      const job = this.jobs.get(id);
      if (job && job.status !== "running") {
        this.jobs.delete(id);
        this.order.splice(this.order.indexOf(id), 1);
        finished -= 1;
      }
    }
  }

  get(id: string): InstallJob | null {
    const job = this.jobs.get(id);
    return job ? cloneJob(job) : null;
  }

  runningForTool(tool: string): boolean {
    return this.runningTools.has(tool);
  }

  list(): InstallJob[] {
    return this.order.map((id) => this.jobs.get(id)).filter((job): job is InstallJob => Boolean(job)).map(cloneJob);
  }
}

let manager = new InstallJobManager(defaultCommandRunner);

export function getInstallJobManager(): InstallJobManager {
  return manager;
}

/** Test helper: replace the job manager (and optionally the command runner). */
export function resetInstallJobManagerForTests(runner?: CommandRunner): void {
  manager = new InstallJobManager(runner ?? defaultCommandRunner);
}
