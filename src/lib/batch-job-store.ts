import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { BatchJob } from "./batch-types";

const JOB_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

export class BatchJobStore {
  private dataDir: string;

  constructor(dataDir?: string) {
    this.dataDir = resolve(
      /* turbopackIgnore: true */
      dataDir ||
        process.env.STUDIO_BATCH_JOBS_DIR ||
        join(process.cwd(), "data", "batch-jobs"),
    );
  }

  directory(): string {
    return this.dataDir;
  }

  newId(): string {
    return `batch_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  }

  private filePath(id: string): string {
    if (!JOB_ID_RE.test(id)) {
      throw new Error("Invalid batch job id");
    }
    return join(this.dataDir, `${id}.json`);
  }

  async save(job: BatchJob): Promise<void> {
    const file = this.filePath(job.id);
    await mkdir(this.dataDir, { recursive: true });
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(job, null, 2), "utf-8");
    await rename(tmp, file);
  }

  async load(id: string): Promise<BatchJob | null> {
    if (!JOB_ID_RE.test(id)) return null;
    try {
      const content = await readFile(this.filePath(id), "utf-8");
      const parsed = JSON.parse(content) as BatchJob;
      if (!parsed || typeof parsed !== "object" || parsed.id !== id) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async list(): Promise<BatchJob[]> {
    let entries;
    try {
      entries = await readdir(this.dataDir, { withFileTypes: true });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }

    const jobs: BatchJob[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -".json".length);
      const job = await this.load(id);
      if (job) jobs.push(job);
    }
    jobs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return jobs;
  }
}
