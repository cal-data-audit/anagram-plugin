// lib/modelCatalog.ts — the curated detector model catalog shown in Settings, in place of
// the removed Hugging Face search. Every entry names one release of one repository and the
// exact revision (tag and commit) it was verified against. Resolving an entry goes through
// the same setupCatalog -> validators -> engine seam as any manifest; an entry whose release
// no longer resolves fails the download like any other. Only releases that resolve against
// the live Hub are listed here, and this list is written by hand, not discovered at run time.
import type { ReleaseRef } from "./detectorReleases";

/** One row in the Settings model browser. `recommended` marks the pinned shipped release. */
export interface ModelCatalogEntry {
  /** The Hugging Face repository id, e.g. `cal-data-audit/anagram-detector`. */
  repoId: string;
  /** The exact release tag and commit this entry resolves, verified against the Hub. */
  releaseRef: ReleaseRef;
  /** The release name shown to the person, e.g. `2026-11-28-400m-ettin_research`. */
  label: string;
  /** One honest sentence: what this model is. */
  description: string;
  /** The writing language the detector is trained and validated for (these are English). */
  language: string;
  /** The number of probability buckets (human / assisted / generated). */
  bucketCount: number;
  /** The release's total download size in bytes, from the verified manifest. */
  approxSizeBytes: number;
  /** The release date, as the release name's date prefix (`YYYY-MM-DD`). */
  releaseDate: string;
  /** True for the pinned release the extension ships as its default. */
  recommended?: boolean;
}

/** A catalog row's button state: still downloadable, already in the registry, or mid-download. */
export type CatalogRowState = "download" | "added" | "busy";

/** The stable key a registry entry maps to on the catalog: repository and release name. */
export function catalogKey(item: ModelCatalogEntry): string {
  return `${item.repoId}@${item.releaseRef.release}`;
}

/** Decide a row's button state from what is in the registry and what is mid-download.
 *  `added` and `busy` are the catalog keys in progress; an added row never turns busy. */
export function catalogRowState(
  item: ModelCatalogEntry,
  added: ReadonlySet<string>,
  busy: ReadonlySet<string>,
): CatalogRowState {
  if (added.has(catalogKey(item))) return "added";
  return busy.has(catalogKey(item)) ? "busy" : "download";
}

/**
 * The curated catalog. All three entries live-resolved through setupCatalog /
 * resolveDetectorRelease on 2026-12-23; their sizes and revisions are those manifests.
 * An entry that stops resolving is dropped here, never shipped broken.
 */
export const modelCatalog: ModelCatalogEntry[] = [
  {
    repoId: "cal-data-audit/anagram-detector",
    releaseRef: {
      release: "2026-11-14-400m-research",
      revision: "854a894b47b747bb512b66ee65439afda8d02c54",
    },
    label: "2026-11-14-400m-research",
    description: "The bundled default detector: a compact 400m-class ModernBERT, shipped inside the extension.",
    language: "en",
    bucketCount: 3,
    approxSizeBytes: 1_582_812_701,
    releaseDate: "2026-11-14",
    recommended: true,
  },
  {
    repoId: "cal-data-audit/anagram-detector",
    releaseRef: {
      release: "2026-11-28-400m-ettin_research",
      revision: "68493e3c88e4ff439c3d73a3d28a55f0ba00657c",
    },
    label: "2026-11-28-400m-ettin_research",
    description: "The 400m detector with the fitted Ettin calibration, the Hub's current default.",
    language: "en",
    bucketCount: 3,
    approxSizeBytes: 1_582_811_913,
    releaseDate: "2026-11-28",
  },
  {
    repoId: "cal-data-audit/anagram-detector",
    releaseRef: {
      release: "2026-11-28-0.8b-qwen3.5_research",
      revision: "6d06a7d82b291b8aea67d1bafd844981b0945857",
    },
    label: "2026-11-28-0.8b-qwen3.5_research",
    description: "A larger Qwen3.5-backed detector (0.8b) for higher-accuracy estimates on capable machines.",
    language: "en",
    bucketCount: 3,
    approxSizeBytes: 1_524_895_764,
    releaseDate: "2026-11-28",
  },
];