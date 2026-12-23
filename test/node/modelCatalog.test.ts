// test/node/modelCatalog.test.ts — the curated model catalog (lib/modelCatalog.ts) and the
// download-and-add seam it drives (lib/ui/modelRegistry.ts downloadAndAdd): every entry is
// well-formed and, with a resolving Hub reply, adds through the same validators and engine
// switch path; a failing entry reports the error and is not registered. The row-button
// states come from the pure catalogRowState helper. The i18n keys the catalog strings use
// exist in both locale files.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  catalogKey,
  catalogRowState,
  modelCatalog,
  type ModelCatalogEntry,
} from "../../lib/modelCatalog";
import { defaultRelease } from "../../lib/detectorReleases";

const calls = vi.hoisted(() => ({
  engine: "inbrowser" as "native" | "inbrowser" | null,
  choose: [] as unknown[],
  modelSelect: [] as unknown[],
  setupReply: null as object | null,
  setupThrow: false,
}));

vi.mock("../../lib/backend/engineChoice", () => ({
  readEngine: () => Promise.resolve(calls.engine),
  chooseEngine: (...args: unknown[]) => { calls.choose.push(args); return Promise.resolve({ ok: true }); },
}));
vi.mock("../../lib/backend/nativeClient", () => ({
  requestComponent: (op: string, payload: unknown) => { if (op === "models.select") calls.modelSelect.push(payload); return Promise.resolve({ kind: "ok" }); },
}));
vi.mock("../../lib/detectorReleases", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/detectorReleases")>();
  return {
    ...actual,
    setupCatalog: () =>
      calls.setupThrow
        ? Promise.reject(new Error("resolve failed"))
        : Promise.resolve({ choices: [], recommended: calls.setupReply, listed: true }),
  };
});

import { downloadAndAdd } from "../../lib/ui/modelRegistry";
import { addRegistryEntry, defaultEntry, listRegistryEntries } from "../../lib/modelRegistry";

const ROOT = join(__dirname, "..", "..");
const en = JSON.parse(readFileSync(join(ROOT, "public", "_locales", "en", "messages.json"), "utf8"));
const zh = JSON.parse(readFileSync(join(ROOT, "public", "_locales", "zh_CN", "messages.json"), "utf8"));
const CATALOG_KEYS = [
  "modelCatalogLabel",
  "modelCatalogDownload",
  "modelCatalogDownloading",
  "modelCatalogAdded",
  "modelRegistryNotRelease",
];

beforeEach(() => {
  fakeBrowser.reset();
  vi.clearAllMocks();
  calls.engine = "inbrowser";
  calls.choose = [];
  calls.modelSelect = [];
  calls.setupReply = null;
  calls.setupThrow = false;
});

/** The pinned manifest is a valid detector release the catalog's resolve path would return. */
const releaseFor = (entry: ModelCatalogEntry) => ({ ...defaultRelease, ...entry.releaseRef });

describe("the curated catalog", () => {
  it("lists more than one entry, each well-formed", () => {
    expect(modelCatalog.length).toBeGreaterThanOrEqual(2);
    for (const entry of modelCatalog) {
      expect(entry.repoId).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/);
      expect(entry.releaseRef.release).toMatch(/^\d{4}-\d{2}-\d{2}-/);
      expect(entry.releaseRef.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(entry.label).toBe(entry.releaseRef.release);
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.language).toBe("en");
      expect(entry.bucketCount).toBe(3);
      expect(entry.approxSizeBytes).toBeGreaterThan(0);
      expect(entry.releaseDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.releaseDate).toBe(entry.releaseRef.release.slice(0, 10));
    }
  });

  it("marks exactly the pinned release as recommended, and it is the first row", () => {
    expect(modelCatalog[0]!.recommended).toBe(true);
    expect(modelCatalog.filter((e) => e.recommended).length).toBe(1);
    expect(modelCatalog[0]!.releaseRef.revision).toBe(defaultRelease.revision);
  });

  it("shows the oldest release first and never a later date before an earlier one", () => {
    const dates = modelCatalog.map((e) => e.releaseDate);
    expect(dates).toEqual([...dates].sort());
    expect(modelCatalog[0]!.releaseDate).toBe(modelCatalog[0]!.releaseRef.release.slice(0, 10));
  });

  it("resolves and downloads each entry when the Hub reply passes the validators", async () => {
    for (const entry of modelCatalog) {
      calls.setupReply = releaseFor(entry);
      const out = await downloadAndAdd(entry.repoId, entry.releaseRef);
      expect(out.ok, entry.label).toBe(true);
      if (out.ok) {
        const entries = await listRegistryEntries();
        expect(entries.some((e) => e.id === out.entry.id)).toBe(true);
      }
    }
  });

  it("reports the error and skips the registry when an entry fails to resolve", async () => {
    const entry = modelCatalog[1]!;
    calls.setupThrow = true;
    const out = await downloadAndAdd(entry.repoId, entry.releaseRef);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error.length).toBeGreaterThan(0);
    const entries = await listRegistryEntries();
    expect(entries.some((e) => e.release.revision === entry.releaseRef.revision)).toBe(false);
  });
});

describe("catalog row button states", () => {
  const added = new Set<string>();
  const busy = new Set<string>();

  it("shows Download for a model not in the registry and not downloading", () => {
    for (const entry of modelCatalog) {
      expect(catalogRowState(entry, added, busy)).toBe("download");
    }
  });

  it("shows Added for an entry already in the registry, even while another downloads", () => {
    const entry = modelCatalog[0]!;
    added.add(catalogKey(entry));
    busy.add(catalogKey(modelCatalog[1]!));
    expect(catalogRowState(entry, added, busy)).toBe("added");
    expect(catalogRowState(modelCatalog[1]!, added, busy)).toBe("busy");
    expect(catalogRowState(modelCatalog[2]!, added, busy)).toBe("download");
  });

  it("shows busy during a download and never downgrades an added model", () => {
    for (const entry of modelCatalog) {
      busy.add(catalogKey(entry));
    }
    expect(catalogRowState(modelCatalog[0]!, added, busy)).toBe("added");
    for (const entry of modelCatalog.slice(1)) {
      expect(catalogRowState(entry, added, busy)).toBe("busy");
    }
  });
});

describe("catalog i18n keys", () => {
  it("declares every catalog string used by the UI in both locale files", () => {
    for (const key of CATALOG_KEYS) {
      expect(en[key]).toBeTruthy();
      expect(zh[key]).toBeTruthy();
    }
  });
});

describe("downloadAndAdd registry guard", () => {
  it("adds an entry only once, deduplicated by its release id", async () => {
    const entry = modelCatalog[0]!;
    calls.setupReply = releaseFor(entry);
    await downloadAndAdd(entry.repoId, entry.releaseRef);
    await downloadAndAdd(entry.repoId, entry.releaseRef);
    const entries = await listRegistryEntries();
    expect(entries.filter((e) => e.release.release === entry.label)).toHaveLength(1);
  });

  it("still offers the pinned release after the foreign registry writes", async () => {
    calls.setupReply = releaseFor(modelCatalog[1]!);
    await downloadAndAdd(modelCatalog[1]!.repoId, modelCatalog[1]!.releaseRef);
    const entries = await listRegistryEntries();
    expect(entries.some((e) => e.id === defaultEntry.id)).toBe(true);
  });
});