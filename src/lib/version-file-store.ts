import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parseRef } from "./parse-ref";

export interface VersionFileData {
  indexTitle: string;
  versionTitle: string;
  language: string;
  actualLanguage: string;
  versionSource: string;
  license: string;
  segments: Record<string, string | string[]>;
}

export interface VersionFolderFile {
  filename: string;
  content: string;
  mtimeMs: number;
  size: number;
}

export interface VersionFolderListing {
  directory: string;
  files: VersionFolderFile[];
}

interface VersionSaveResult {
  value: string | string[];
  inserted: boolean;
}

// Next can bundle route handlers separately. Share their write queue in this process.
const processStore = globalThis as typeof globalThis & {
  studioVersionWrites?: Map<string, Promise<unknown>>;
};
const pendingWrites = (processStore.studioVersionWrites ??= new Map());

async function queueVersionWrite<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const write = (pendingWrites.get(path) ?? Promise.resolve())
    .catch(() => { /* A failed save must not block later attempts. */ })
    .then(operation);
  pendingWrites.set(path, write);
  try {
    return await write;
  } finally {
    if (pendingWrites.get(path) === write) pendingWrites.delete(path);
  }
}

export interface SavedVersionSummary {
  indexTitle: string;
  actualLanguage: string;
  versionTitle: string;
  refCount: number;
}

const DEFAULT_METADATA_BASE = {
  language: "en",
  versionSource: "https://github.com/user/sefaria-studio",
  license: "CC0",
} as const;

function buildVersionTitle(actualLanguage: string): string {
  return `Sefaria Translation Studio [${actualLanguage}]`;
}

function sanitizeFilename(title: string): string {
  return title.replace(/[\/\\:*?"<>|]/g, "_");
}

function escapeCSVField(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function parseVersion(content: string, path: string): VersionFileData {
  let data: VersionFileData | null;
  try {
    data = JSON.parse(content);
  } catch {
    throw new Error(`Invalid Version file: ${path} (malformed JSON)`);
  }
  const segments = data?.segments;
  if (!data || !segments || typeof segments !== "object" || Array.isArray(segments) ||
    !Object.values(segments).every(isVersionSegment)) {
    throw new Error(`Invalid Version file: ${path} (expected a Ref-to-draft map)`);
  }
  return data;
}

export function isVersionSegment(value: unknown): value is string | string[] {
  return typeof value === "string" ||
    (Array.isArray(value) && value.every((part) => typeof part === "string"));
}

export function findVersionSegment(
  segments: VersionFileData["segments"] | undefined,
  normalizedRef: string,
): string | string[] | undefined {
  if (!segments) return undefined;
  if (Object.hasOwn(segments, normalizedRef)) return segments[normalizedRef];

  // Match a legacy spelling without rekeying it or changing its export.
  let match: string | string[] | undefined;
  for (const [key, value] of Object.entries(segments)) {
    let ref: string;
    try {
      ref = parseRef(key).ref;
    } catch (err) {
      if (err instanceof URIError) continue; // Leave malformed legacy URL keys intact.
      throw err;
    }
    if (ref !== normalizedRef) continue;
    if (match !== undefined) throw new Error(`Multiple stored Ref aliases match ${normalizedRef}`);
    match = value;
  }
  return match;
}

export class VersionFileStore {
  private dataDir: string;

  constructor(dataDir?: string) {
    this.dataDir = resolve(
      /* turbopackIgnore: true */
      dataDir || process.env.STUDIO_VERSIONS_DIR || join(process.cwd(), "data", "versions"),
    );
  }

  directory(): string {
    return this.dataDir;
  }

  private filePath(indexTitle: string, actualLanguage: string): string {
    return join(
      this.dataDir,
      `${sanitizeFilename(indexTitle)}__${sanitizeFilename(actualLanguage)}.json`,
    );
  }

  /**
   * Read all Version JSON files (and any CSV exports placed in the folder)
   * so a local client such as the Chrome extension can sync the folder.
   */
  async list(): Promise<VersionFolderListing> {
    let entries;
    try {
      entries = await readdir(this.dataDir, { withFileTypes: true });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return { directory: this.dataDir, files: [] };
      }
      throw err;
    }

    const files: VersionFolderFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      if (!/\.(json|csv)$/i.test(entry.name)) continue;
      try {
        const file = await open(join(this.dataDir, entry.name), "r");
        try {
          const content = await file.readFile("utf-8");
          const info = await file.stat();
          files.push({ filename: entry.name, content, mtimeMs: info.mtimeMs, size: info.size });
        } finally {
          await file.close();
        }
      } catch {
        // Skip files that disappear or become unreadable during the scan.
      }
    }
    files.sort((a, b) => a.filename.localeCompare(b.filename));
    return { directory: this.dataDir, files };
  }

  async listSavedVersions() {
    const { files } = await this.list();
    const versions: SavedVersionSummary[] = [];
    const unreadable: string[] = [];
    for (const file of files) {
      if (!file.filename.endsWith(".json")) continue;
      try {
        const data = parseVersion(file.content, file.filename);
        if (typeof data.indexTitle !== "string" || typeof data.actualLanguage !== "string" ||
          file.filename !== basename(this.filePath(data.indexTitle, data.actualLanguage))) continue;
        versions.push({
          indexTitle: data.indexTitle,
          actualLanguage: data.actualLanguage,
          versionTitle: data.versionTitle || buildVersionTitle(data.actualLanguage),
          refCount: Object.keys(data.segments).length,
        });
      } catch {
        unreadable.push(file.filename);
      }
    }
    versions.sort((a, b) => a.indexTitle.localeCompare(b.indexTitle) || a.actualLanguage.localeCompare(b.actualLanguage));
    return { versions, unreadable };
  }

  async save(
    indexTitle: string,
    ref: string,
    drafts: string | string[],
    actualLanguage: string,
  ): Promise<VersionSaveResult> {
    const normalizedRef = parseRef(ref).ref;
    const path = this.filePath(indexTitle, actualLanguage);
    return queueVersionWrite(path, () => this.saveVersion(path, indexTitle, normalizedRef, drafts, actualLanguage));
  }

  async updateSegment(
    indexTitle: string,
    actualLanguage: string,
    ref: string,
    expected: string | string[],
    replacement: string | string[] | null,
  ): Promise<"updated" | "missing" | "conflict" | "invalid"> {
    const path = this.filePath(indexTitle, actualLanguage);
    return queueVersionWrite(path, async () => {
      const data = await this.load(indexTitle, actualLanguage);
      if (!data || data.indexTitle !== indexTitle || data.actualLanguage !== actualLanguage ||
        !Object.hasOwn(data.segments, ref)) return "missing";
      const current = data.segments[ref];
      if (JSON.stringify(current) !== JSON.stringify(expected)) return "conflict";
      if (replacement === null) {
        delete data.segments[ref];
      } else {
        // An array represents numbered children in exports. Keep every slot.
        if (Array.isArray(current) !== Array.isArray(replacement) ||
          (Array.isArray(current) && current.length !== replacement.length)) return "invalid";
        data.segments[ref] = replacement;
      }
      await this.writeVersion(path, data);
      return "updated";
    });
  }

  private async saveVersion(
    path: string,
    indexTitle: string,
    normalizedRef: string,
    drafts: string | string[],
    actualLanguage: string,
  ): Promise<VersionSaveResult> {
    let data = await this.load(indexTitle, actualLanguage);
    if (!data) {
      data = {
        indexTitle,
        ...DEFAULT_METADATA_BASE,
        versionTitle: buildVersionTitle(actualLanguage),
        actualLanguage,
        segments: {},
      };
    }
    const existing = findVersionSegment(data.segments, normalizedRef);
    if (existing !== undefined) return { value: existing, inserted: false };

    data.segments = { ...data.segments, [normalizedRef]: drafts };
    await this.writeVersion(path, data);
    return { value: drafts, inserted: true };
  }

  private async writeVersion(path: string, data: VersionFileData) {
    await mkdir(this.dataDir, { recursive: true });
    const temporaryPath = join(this.dataDir, `.studio-${randomUUID()}.tmp`);
    const file = await open(temporaryPath, "wx");
    try {
      try {
        await file.writeFile(JSON.stringify(data, null, 2), "utf-8");
      } finally {
        await file.close();
      }
      await rename(temporaryPath, path);
    } catch (err) {
      await rm(temporaryPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async load(
    indexTitle: string,
    actualLanguage: string,
  ): Promise<VersionFileData | null> {
    const path = this.filePath(indexTitle, actualLanguage);
    let content: string;
    try {
      content = await readFile(path, "utf-8");
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }

    return parseVersion(content, path);
  }

  async exportCSV(indexTitle: string, actualLanguage: string): Promise<string> {
    const data = await this.load(indexTitle, actualLanguage);
    if (!data) return "";

    const versionTitle = buildVersionTitle(actualLanguage);
    const rows: string[][] = [
      ["Index Title", data.indexTitle],
      ["Version Title", versionTitle],
      ["Language", data.language],
      ["Version Source", data.versionSource],
      ["Version Notes", ""],
    ];

    for (const [ref, text] of Object.entries(data.segments)) {
      if (Array.isArray(text)) {
        text.forEach((t, i) => {
          rows.push([`${ref}:${i + 1}`, t]);
        });
      } else {
        rows.push([ref, text]);
      }
    }

    return rows.map((row) => row.map(escapeCSVField).join(",")).join("\n");
  }
}
