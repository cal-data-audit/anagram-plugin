// lib/ui/modelRegistry.ts — the Settings control for the detector model registry: pick the
// active model from the entries the person added (plus the pinned release), and add any of a
// short, curated catalog of detectors by click-download. The switch reaches the engine in use
// through the existing seam only: the in-browser engine via chooseEngine (which restarts it on
// the chosen release), the local engine via models.select. No new transport. A catalog entry is
// addable only when its release passes the same validators the pinned release does.
import { t } from "../i18n";
import { readEngine, chooseEngine } from "../backend/engineChoice";
import { requestComponent } from "../backend/nativeClient";
import {
  detectorBytes,
  setupCatalog,
  type DetectorRelease,
  type ReleaseRef,
} from "../detectorReleases";
import { catalogKey, catalogRowState, modelCatalog, type ModelCatalogEntry } from "../modelCatalog";
import { engineTierChoice } from "../webengine/tierStore";
import {
  addRegistryEntry,
  defaultEntry,
  listRegistryEntries,
  watchRegistry,
  type ModelRegistryEntry,
} from "../modelRegistry";

/** A registry entry's one-line name in the switcher: release name, then a short commit. */
function entryLabel(entry: ModelRegistryEntry): string {
  return entry.label + " · " + entry.release.revision.slice(0, 7);
}

/** Switch the active model to `release`, routed to whichever engine is in use. */
export async function switchRelease(release: DetectorRelease): Promise<{ ok: boolean; error?: string }> {
  const engine = await readEngine();
  if (engine === "native") {
    const reply = await requestComponent("models.select", { release });
    return reply.kind === "ok" ? { ok: true } : { ok: false, error: reply.message ?? reply.code ?? "componentFailed" };
  }
  if (engine === "inbrowser") {
    const reply = await chooseEngine("inbrowser", undefined, undefined, release);
    return reply.ok ? { ok: true } : { ok: false, error: reply.error ?? "engineSwitchFailed" };
  }
  return { ok: false, error: "engineNotSetUp" };
}

/** A byte count as compact display text. */
function formatBytes(bytes: number): string {
  if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(1)} GB`;
  if (bytes >= 2 ** 20) return `${Math.round(bytes / 2 ** 20)} MB`;
  return `${Math.round(bytes / 2 ** 10)} KB`;
}

/** A downloadAndAdd outcome: the failure message, or the newly added entry when it succeeded. */
type AddOutcome =
  | { ok: true; entry: ModelRegistryEntry; label: string }
  | { ok: false; error: string };

function smallButton(kind: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn";
  b.dataset.variant = kind;
  b.dataset.size = "sm";
  return b;
}

/** Resolve a catalog entry's named release, switch to it, and register it in the registry.
 *  The entry is only written once the engine accepted the release, so the switch and the
 *  store agree; the returned entry's id is what the status line reports the size of. */
export async function downloadAndAdd(repoId: string, ref: ReleaseRef): Promise<AddOutcome> {
  let release: DetectorRelease;
  try {
    const shelf = await setupCatalog(repoId, ref, AbortSignal.timeout(30000));
    if (!shelf.recommended) return { ok: false, error: t("modelRegistryNotRelease", repoId) };
    release = shelf.recommended;
  } catch {
    return { ok: false, error: t("modelRegistryNotRelease", repoId) };
  }
  const out = await switchRelease(release);
  if (!out.ok) return { ok: false, error: out.error ?? t("engineSwitchFailed") };
  const entry: ModelRegistryEntry = {
    id: `${release.release}@${release.revision}`,
    label: release.release,
    release,
  };
  await addRegistryEntry(entry);
  return { ok: true, entry, label: `${entryLabel(entry)} · ${formatBytes(detectorBytes(release))}` };
}

export function mountModelRegistry(host: HTMLElement): { refresh(): Promise<void>; destroy(): void } {
  const label = document.createElement("label");
  label.htmlFor = "model-registry-select";
  label.textContent = t("modelRegistryLabel");
  const select = document.createElement("select");
  select.className = "select";
  select.id = label.htmlFor;
  const active = document.createElement("span");
  const choice = document.createElement("div");
  choice.className = "detector-choice";
  choice.append(label, select, active);
  const error = document.createElement("p");
  error.setAttribute("role", "status");
  error.className = "detector-status";

  const catalogLabel = document.createElement("h3");
  catalogLabel.id = "model-catalog-heading";
  catalogLabel.textContent = t("modelCatalogLabel");
  const catalog = document.createElement("ul");
  catalog.className = "model-catalog";
  catalog.setAttribute("aria-labelledby", catalogLabel.id);
  host.append(choice, error, catalogLabel, catalog);

  let entries: ModelRegistryEntry[] = [];
  let activeId = defaultEntry.id;
  const busyRows = new Set<string>();

  function paintCatalog(): void {
    const added = new Set(entries.map((e) => `${e.release.repository}@${e.release.release}`));
    catalog.replaceChildren(...modelCatalog.map((item) => {
      const row = document.createElement("li");
      row.className = "model-catalog-row";
      const title = document.createElement("span");
      title.className = "model-catalog-title";
      title.textContent = item.label;
      const meta = document.createElement("span");
      meta.className = "model-catalog-meta";
      const bits = [item.description, `${formatBytes(item.approxSizeBytes)} · ${item.releaseDate}`];
      meta.textContent = bits.join("  ");
      const add = smallButton("default");
      add.dataset.catalog = catalogKey(item);
      const state = catalogRowState(item, added, busyRows);
      if (state === "added") {
        add.textContent = t("modelCatalogAdded");
        add.disabled = true;
      } else if (state === "busy") {
        add.textContent = t("modelCatalogDownloading");
        add.disabled = true;
      } else {
        add.textContent = t("modelCatalogDownload");
      }
      row.append(title, meta, add);
      return row;
    }));
  }

  function paint(): void {
    const single = entries.length <= 1;
    select.hidden = single;
    select.disabled = entries.length === 0 || busyRows.size > 0;
    select.replaceChildren(...entries.map((e) => new Option(entryLabel(e), e.id)));
    const current = entries.find((e) => e.id === activeId) ?? entries[0];
    select.value = current?.id ?? "";
    active.hidden = single;
    active.textContent = current ? entryLabel(current) : "";
    paintCatalog();
  }

  async function refresh(): Promise<void> {
    entries = await listRegistryEntries();
    const engine = await readEngine().catch(() => null);
    // The engine in use reports the release it runs; highlight that entry.
    let reported: string | null = null;
    if (engine === "native") {
      const reply = await requestComponent("status");
      const s = reply.kind === "ok" ? reply.snapshot.settings : null;
      if (s?.release && s.revision) reported = `${s.release}@${s.revision}`;
    } else if (engine === "inbrowser") {
      const choice = await engineTierChoice.getValue().catch(() => null);
      reported = choice?.release ? `${choice.release.release}@${choice.release.revision}` : null;
    }
    activeId = entries.find((e) =>
      e.release.release === defaultEntry.release.release && e.release.revision === defaultEntry.release.revision)?.id
      ?? (reported ? entries.find((e) => e.id === reported)?.id ?? defaultEntry.id : defaultEntry.id);
    paint();
  }

  async function downloadEntry(item: ModelCatalogEntry): Promise<void> {
    const key = catalogKey(item);
    busyRows.add(key);
    error.textContent = "";
    paintCatalog();
    const out = await downloadAndAdd(item.repoId, item.releaseRef);
    busyRows.delete(key);
    if (!out.ok) error.textContent = out.error;
    await refresh();
  }

  select.addEventListener("change", async () => {
    if (busyRows.size > 0) return;
    const entry = entries.find((e) => e.id === select.value);
    if (!entry) return;
    error.textContent = "";
    const out = await switchRelease(entry.release);
    if (!out.ok) error.textContent = out.error ?? t("engineSwitchFailed");
    await refresh();
  });

  catalog.addEventListener("click", (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-catalog]");
    if (!button) return;
    const item = modelCatalog.find((c) => catalogKey(c) === button.dataset.catalog);
    if (!item) return;
    if (busyRows.has(catalogKey(item))) return;
    void downloadEntry(item);
  });

  watchRegistry((next) => { entries = next; paint(); });
  refresh();
  return {
    refresh,
    destroy: () => host.replaceChildren(),
  };
}