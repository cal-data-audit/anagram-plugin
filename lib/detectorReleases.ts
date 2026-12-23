import { checkDetector, checkBackbone } from "./detectorFormat";
import { minimumModelMemoryGiB, qwenCpuWeightBytes } from "./webengine/qwenMemory";
import migration from "../anagramd/detector-migration.json";
import initial from "../anagramd/detector-release.json";
export type DetectorRelease = typeof initial & { minBrowserMemoryGiB?: number };
export const defaultRelease = initial;
export const detectorRepo = initial.repository;
// These commits carry identical model bytes in both repositories.
const movedRevisions = new Map(Object.entries(migration.revisions));
export const hubRoot = (repository: string) => `https://huggingface.co/${repository}`;
export const hubApi = (repository: string) => `https://huggingface.co/api/models/${repository}`;
export function detectorRevisionUrl(revision: string, repository = detectorRepo): string {
  return `${hubRoot(repository)}/tree/${encodeURIComponent(movedRevisions.get(revision) ?? revision)}`;
}
const commit = /^[0-9a-f]{40}$/;
const name = /^(\d{4}-\d{2}-\d{2})-((?:[1-9]\d*|0(?=\.))(?:\.\d+)?)([mb])(?:-[a-z0-9]+(?:[._-][a-z0-9]+)*)?$/;
export function releaseName(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 96) return false;
  const match = name.exec(value);
  const date = match?.[1];
  if (!match || Number(match[2]) <= 0) return false;
  if (!date) return false;
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
}
function auxiliaryLimit(path: string) {
  return (path === "tokenizer/tokenizer.json" ? 32 : 16) * 2 ** 20;
}
/** A Hugging Face model repository id: `owner/name`, the two slash-separated path segments. */
export function validRepoId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 255 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}
export function validRelease(r: unknown): r is DetectorRelease {
  if (!r || typeof r !== "object") return false;
  const p = r as DetectorRelease;
  return (
    validRepoId(p.repository) &&
    p.schema_version === 1 &&
    (p.minBrowserMemoryGiB === undefined || (Number.isSafeInteger(p.minBrowserMemoryGiB) && p.minBrowserMemoryGiB > 0 && p.minBrowserMemoryGiB <= 128)) &&
    releaseName(p.release) &&
    typeof p.revision === "string" &&
    commit.test(p.revision) &&
    Array.isArray(p.files) &&
    p.files.length === initial.files.length &&
    initial.files.every(({ path }) =>
      p.files.some(
        (f) =>
          f?.path === path &&
          typeof f.sha256 === "string" &&
          /^[a-f0-9]{64}$/.test(f.sha256) &&
          Number.isSafeInteger(f.size_bytes) &&
          f.size_bytes > 0 &&
          f.size_bytes <= (path === "backbone/model.safetensors" ? 32 * 2 ** 30 : auxiliaryLimit(path)),
      ),
    )
  );
}
/** Only on reads from local storage. New selections must already use the current repository. */
export function restoreRelease(value: unknown): DetectorRelease {
  if (value && typeof value === "object" && "repository" in value && value.repository === migration.repository) {
    const old = value as DetectorRelease;
    if (!Array.isArray(old.files)) throw new Error("Invalid saved detector release");
    value = {
      ...old, repository: detectorRepo, revision: movedRevisions.get(old.revision) ?? old.revision,
      files: old.files.map(file => file?.path === "model.json" ? { ...file, path: "config.json" } : file),
    };
  }
  if (!validRelease(value)) throw new Error("Invalid saved detector release");
  return value;
}

export function detectorBytes(pin: DetectorRelease): number {
  return pin.files.reduce((sum, file) => sum + file.size_bytes, 0);
}

export interface ReleaseRef {
  release: string;
  revision: string;
}
async function read(url: string, limit: number, signal?: AbortSignal) {
  const response = await fetch(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal,
    cache: "no-cache",
  });
  if (!response.ok) throw new Error(`Hugging Face HTTP ${response.status}`);
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("Release metadata exceeds the size limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
export async function listDetectorReleases(repository = detectorRepo, signal?: AbortSignal): Promise<ReleaseRef[]> {
  const data = JSON.parse(new TextDecoder().decode(await read(hubApi(repository) + "/refs", 2 ** 20, signal)));
  const refs = new Map<string, ReleaseRef>();
  for (const r of [...(data.tags ?? []), ...(data.branches ?? [])]) {
    if (releaseName(r.name) && commit.test(r.targetCommit))
      refs.set(r.name, { release: r.name, revision: r.targetCommit });
  }
  return [...refs.values()].sort(
    (a, b) =>
      b.release.slice(0, 10).localeCompare(a.release.slice(0, 10)) ||
      a.release.localeCompare(b.release, "en", { numeric: true }),
  );
}
interface HubRevision {
  sha: string;
  siblings: { rfilename: string; size: number; lfs?: { sha256: string } }[];
}

async function revisionInfo(revision: string, repository: string, signal?: AbortSignal): Promise<HubRevision> {
  return JSON.parse(new TextDecoder().decode(await read(hubApi(repository) + "/revision/" + revision + "?blobs=true", 2 ** 20, signal)));
}

export interface SetupCatalog {
  choices: ReleaseRef[];
  recommended: DetectorRelease | null;
  listed: boolean;
}

/** The Hub exposes revision metadata even when a gated repository restricts its refs. */
export async function setupCatalog(repository = detectorRepo, signal?: AbortSignal): Promise<SetupCatalog> {
  const [refs, info] = await Promise.all([
    listDetectorReleases(repository, signal).catch(() => null),
    revisionInfo("default", repository, signal).catch(() => null),
  ]);
  const choices = [...(refs ?? [])];
  let recommended: DetectorRelease | null = null;
  if (info && commit.test(info.sha)) {
    let ref = choices.find(r => r.revision === info.sha) ?? (info.sha === initial.revision ? initial : null);
    // A maintainer can move the default branch before creating its dated tag.
    if (!ref) {
      try {
        const bytes = await read(`${hubRoot(repository)}/resolve/${info.sha}/config.json`, 65536, signal);
        const meta = JSON.parse(new TextDecoder().decode(bytes));
        const release = meta.release_id ?? `${meta.release_date}-${meta.size}`;
        if (releaseName(release)) ref = {release, revision:info.sha};
      } catch { /* The Hub may restrict access to this revision's files. */ }
    }
    if (ref) {
      // The pinned commit's file set only describes the pinned repository.
      if (repository === detectorRepo && info.sha === initial.revision) {
        const files = initial.files.map(file => {
          const live = info.siblings?.find(item => item.rfilename === file.path);
          if (live?.size !== file.size_bytes || (live.lfs && live.lfs.sha256 !== file.sha256)) return null;
          return { ...file, size_bytes: live.size };
        });
        if (files.every(file => file !== null)) recommended = { ...initial, files };
      } else {
        recommended = await resolveDetectorRelease(ref, signal, info, repository).catch(() => null);
      }
    }
  }
  if (recommended && !choices.some(ref => ref.revision === recommended.revision)) choices.unshift({release: recommended.release, revision: recommended.revision});
  if (repository === detectorRepo && !choices.some(ref => ref.revision === initial.revision)) choices.push({release: initial.release, revision: initial.revision});
  return { choices, recommended, listed: refs !== null };
}

export async function resolveDetectorRelease(
  ref: ReleaseRef,
  signal?: AbortSignal,
  info?: HubRevision,
  repository = detectorRepo,
): Promise<DetectorRelease> {
  if (!releaseName(ref.release) || !commit.test(ref.revision)) throw new Error("Invalid detector release");
  if (ref.release === initial.release && ref.revision === initial.revision) return initial;
  const data = info ?? await revisionInfo(ref.revision, repository, signal);
  if (data.sha !== ref.revision) throw new Error("Release revision changed");
  const smallFiles = new Map<string, Uint8Array<ArrayBuffer>>();
  const metadata = async (path: string) => {
    const bytes = await read(`${hubRoot(repository)}/resolve/${ref.revision}/${path}`, 65536, signal);
    smallFiles.set(path, bytes);
    return JSON.parse(new TextDecoder().decode(bytes));
  };
  const [meta, config, crf] = await Promise.all(
    ["config.json", "backbone/config.json", "crf.json"].map(metadata),
  );
  checkDetector(meta, crf, ref.release);
  checkBackbone(config, meta.window, meta.architecture);
  const files = await Promise.all(
    initial.files.map(async ({ path }) => {
      const item = data.siblings?.find((s: { rfilename: string }) => s.rfilename === path);
      if (!item || !Number.isSafeInteger(item.size) || item.size <= 0)
        throw new Error("Incomplete detector release");
      let sha256 = item.lfs?.sha256;
      if (!sha256) {
        if (item.size > auxiliaryLimit(path)) throw new Error("Missing weight checksum");
        const bytes =
          smallFiles.get(path) ?? (await read(`${hubRoot(repository)}/resolve/${ref.revision}/${path}`, item.size, signal));
        if (bytes.length !== item.size) throw new Error("Incomplete metadata");
        sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      }
      return { path, size_bytes: item.size as number, sha256 };
    }),
  );
  const pin = { ...initial, repository, ...ref, files, ...(config.model_type === "qwen3_5_text" ?
    {minBrowserMemoryGiB: Math.max(4, minimumModelMemoryGiB(qwenCpuWeightBytes(config.layer_types)))} : {}) };
  if (!validRelease(pin)) throw new Error("Invalid release files");
  return pin;
}
export interface HubModelSummary {
  id: string;
  createdAt: string;
  lastModified?: string;
  downloads: number;
}

/** The category the HF models API can filter on (a tag the repo lists, e.g. `safetensors`). */
type HubFilter =
  | "safetensors"
  | "authorship-detection";

/** One search-result card, or null when the candidate is a private or gated repository.
 *  `full=true` adds `lastModified` and `sha` to the compact list entry. */
function asHubModel(value: unknown): HubModelSummary | null {
  if (!value || typeof value !== "object") return null;
  const m = value as Record<string, unknown>;
  if (typeof m.id !== "string" || !validRepoId(m.id)) return null;
  if (m.private === true || m.gated === true) return null;
  return {
    id: m.id,
    createdAt: typeof m.createdAt === "string" ? m.createdAt : "",
    lastModified: typeof m.lastModified === "string" ? m.lastModified : undefined,
    downloads: Number.isSafeInteger(m.downloads) ? (m.downloads as number) : 0,
  };
}

/**
 * Full-text search over public Hugging Face models. The Hub has no tag for anagram
 * detectors, so there is no exact filter: `search` matches the repository name and the
 * `filter` param only narrows to tags a repo already lists. Scans are not possible;
 * the caller must know or guess an owner or a name.
 */
export async function searchDetectorModels(
  query: string,
  signal?: AbortSignal,
  filter?: HubFilter,
  limit = 20,
): Promise<HubModelSummary[]> {
  const params = new URLSearchParams({ search: query, limit: String(limit), full: "true" });
  if (filter) params.set("filter", filter);
  const bytes = await read(`https://huggingface.co/api/models?${params}`, 2 ** 20, signal);
  const data = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(data)) throw new Error("Hugging Face search reply is not a list");
  return data.map(asHubModel).filter((m): m is HubModelSummary => m !== null);
}

/** Extract an owner/name repository id from a pasted HF model link or bare id, else null. */
export function repositoryFromHfUrl(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (validRepoId(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.hostname !== "huggingface.co") return null;
    const [owner, name] = url.pathname.split("/").filter(Boolean);
    if (!owner || !name) return null;
    return validRepoId(`${owner}/${name}`) ? `${owner}/${name}` : null;
  } catch {
    return null;
  }
}
