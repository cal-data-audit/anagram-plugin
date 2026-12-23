// test/node/modelRegistry.test.ts — the detector model registry (lib/modelRegistry.ts):
// the pinned release is the default, added entries persist and revalidate on read, and
// entries that no longer validate are dropped without breaking the registry.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { defaultRelease, validRelease } from "../../lib/detectorReleases";
import {
  addRegistryEntry,
  defaultEntry,
  listRegistryEntries,
  removeRegistryEntry,
  validRegistry,
  watchRegistry,
  type ModelRegistryEntry,
} from "../../lib/modelRegistry";

beforeEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
});

/** A second valid release of the same detector family, different name (and so id). */
const other = (): ModelRegistryEntry => ({
  id: "2026-11-28-0.8b-qwen3.5_research@1111111111111111111111111111111111111111",
  label: "2026-11-28-0.8b-qwen3.5_research",
  release: {
    ...defaultRelease,
    release: "2026-11-28-0.8b-qwen3.5_research",
    revision: "1111111111111111111111111111111111111111",
  },
});

/** Seed storage.local exactly as the worker would have written it. */
const stored = (value: unknown): Promise<void> =>
  fakeBrowser.storage.local.set({ modelRegistry: value });

describe("the detector model registry", () => {
  it("has the pinned release as its only default on a fresh install", async () => {
    const entries = await listRegistryEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.id).toBe(defaultEntry.id);
    expect(entries[0]!.release).toEqual(defaultRelease);
  });

  it("never lets the registry lose the pinned release, whatever is stored", async () => {
    const entries = validRegistry([other()]);
    expect(entries.some((e) => e.id === defaultEntry.id)).toBe(true);
    // The pinned release is always first, then the stored entries in their order.
    expect(entries.map((e) => e.id)).toEqual([defaultEntry.id, other().id]);
  });

  it("persists an added entry and re-reads it from storage", async () => {
    const entry = other();
    await addRegistryEntry(entry);
    const entries = await listRegistryEntries();
    expect(entries.some((e) => e.id === entry.id)).toBe(true);
    // The write really landed in storage, not just in memory.
    const raw = await fakeBrowser.storage.local.get("modelRegistry");
    expect((raw.modelRegistry as ModelRegistryEntry[]).some((e) => e.id === entry.id)).toBe(true);
  });

  it("deduplicates by id, keeping the newest write", async () => {
    const entry = other();
    await addRegistryEntry(entry);
    const relabelled = { ...entry, label: "renamed" };
    await addRegistryEntry(relabelled);
    const entries = await listRegistryEntries();
    expect(entries.filter((e) => e.id === entry.id)).toHaveLength(1);
    expect(entries.find((e) => e.id === entry.id)!.label).toBe("renamed");
  });

  it("keeps an entry added from a foreign Hugging Face repository", async () => {
    const foreign = other();
    foreign.label = "acme-detector";
    foreign.release = { ...foreign.release, repository: "acme/detector" };
    expect(validRelease(foreign.release)).toBe(true);
    await addRegistryEntry(foreign);
    const entries = await listRegistryEntries();
    expect(entries.find((e) => e.id === foreign.id)?.release.repository).toBe("acme/detector");
  });

  it("drops stored entries that no longer validate, then keeps the pinned release", async () => {
    const bad = {
      id: "2026-11-28-0.8b-qwen3.5_research@badbadbadbadbadbadbadbadbadbadbadbadbad",
      label: "truncated",
      release: { ...other().release, files: other().release.files.slice(0, 3) },
    };
    expect(validRelease(bad.release)).toBe(false);
    await stored([bad, other(), { id: 5 }]);
    const entries = await listRegistryEntries();
    const ids = entries.map((e) => e.id);
    expect(ids).toContain(other().id);
    expect(ids).toContain(defaultEntry.id);
    expect(ids).not.toContain(bad.id);
  });

  it("refuses to remove the pinned release", async () => {
    await addRegistryEntry(other());
    const entries = await removeRegistryEntry(defaultEntry.id);
    expect(entries.some((e) => e.id === defaultEntry.id)).toBe(true);
  });

  it("removes an added entry by id", async () => {
    await addRegistryEntry(other());
    const remaining = await removeRegistryEntry(other().id);
    expect(remaining.some((e) => e.id === other().id)).toBe(false);
    expect(remaining.some((e) => e.id === defaultEntry.id)).toBe(true);
  });

  it("treats a stored non-array as the fresh default", async () => {
    await stored({ not: "an array" });
    expect(await listRegistryEntries()).toEqual([defaultEntry]);
  });

  it("watches registry changes", async () => {
    const seen: ModelRegistryEntry[][] = [];
    watchRegistry((next) => seen.push(next));
    await addRegistryEntry(other());
    // The watch callback sees the new list; the change also surfaces via listRegistryEntries.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[seen.length - 1]!.some((e) => e.id === other().id)).toBe(true);
  });
});