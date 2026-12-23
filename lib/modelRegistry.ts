// lib/modelRegistry.ts — the detector model registry: the pinned release plus any
// detector-release.json-shaped manifests the person adds in Settings, kept in extension
// storage. The registry only stores what the engines already validate (lib/detectorReleases.ts
// validRelease + the release metadata checkers); it introduces no new model format, no new
// architecture and no transport of its own. Choosing an entry goes through the existing
// engine seam (lib/backend/engineChoice.ts chooseEngine for the in-browser engine,
// models.select for the local engine), never a new one. Scoring stays on-device.
import { defineItem } from "./settings/item";
import { defaultRelease, restoreRelease, validRelease, type DetectorRelease } from "./detectorReleases";

/** One model a person can switch to in Settings. `release` is the manifest both engines
 *  already accept; `id` and `label` are for the registry's own bookkeeping and display. */
export interface ModelRegistryEntry {
  /** Stable identity: the release name and commit, e.g. `2026-11-14-400m-research@854a894b…`. */
  id: string;
  /** The name shown in the Settings switcher. */
  label: string;
  /** The detector-release.json-shaped manifest, exactly as the engines validate it. */
  release: DetectorRelease;
}

/** The pinned release, as a registry entry: a fresh install's registry is just this, so a
 *  new (or reset) installation selects the same detector it did before this feature. */
export const defaultEntry: ModelRegistryEntry = {
  id: `${defaultRelease.release}@${defaultRelease.revision}`,
  label: defaultRelease.release,
  release: defaultRelease,
};

const FALLBACK: ModelRegistryEntry[] = [defaultEntry];

const stored = defineItem<ModelRegistryEntry[]>("local:modelRegistry", { fallback: FALLBACK });

export const registryKey = stored.key as "local:modelRegistry";

/** A stored value with every entry's manifest revalidated against the current validators;
 *  entries that no longer validate are dropped rather than allowed to break a switch. */
export function validRegistry(value: unknown): ModelRegistryEntry[] {
  if (!Array.isArray(value)) return [defaultEntry];
  const out: ModelRegistryEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<ModelRegistryEntry>;
    if (typeof entry.id !== "string" || typeof entry.label !== "string") continue;
    let release: DetectorRelease | null = null;
    if (entry.release && typeof entry.release === "object") {
      try { release = restoreRelease(entry.release); } catch { continue; }
    }
    if (!release || !validRelease(release)) continue;
    out.push({ id: entry.id, label: entry.label, release });
  }
  // A registry that lost its pinned entry still offers it: it is always a valid choice.
  if (!out.some(e => e.id === defaultEntry.id)) out.unshift(defaultEntry);
  return out;
}

/** Every entry, each release revalidated on read, with the pinned release always present. */
export async function listRegistryEntries(): Promise<ModelRegistryEntry[]> {
  const value = await stored.getValue().catch(() => null);
  return validRegistry(value);
}

/** Add a manifest the user supplied, deduplicated by id; returns the full new registry. */
export async function addRegistryEntry(entry: ModelRegistryEntry): Promise<ModelRegistryEntry[]> {
  const current = await listRegistryEntries();
  const next = [entry, ...current.filter(e => e.id !== entry.id)];
  await stored.setValue(next);
  return validRegistry(next);
}

/** Drop an entry by id; the pinned release cannot be removed. */
export async function removeRegistryEntry(id: string): Promise<ModelRegistryEntry[]> {
  if (id === defaultEntry.id) return listRegistryEntries();
  const next = (await listRegistryEntries()).filter(e => e.id !== id);
  await stored.setValue(next);
  return next;
}

/** Follow registry changes, giving the revalidated list. */
export function watchRegistry(changed: (entries: ModelRegistryEntry[]) => void): () => void {
  return stored.watch((value) => changed(validRegistry(value)));
}