// lib/ui/modelRegistry.ts — the Settings control for the detector model registry: pick the
// active model from the entries the person added (plus the pinned release), discover a model
// on Hugging Face and add it by click-download, or add one by pasting its HF link. The switch
// reaches the engine in use through the existing seam only: the in-browser engine via
// chooseEngine (which restarts it on the chosen release), the local engine via models.select.
// No new transport. A repository is addable only when its default release passes the same
// validators the pinned release does.
import { t } from "../i18n";
import { readEngine, chooseEngine } from "../backend/engineChoice";
import { requestComponent } from "../backend/nativeClient";
import {
  detectorBytes,
  repositoryFromHfUrl,
  searchDetectorModels,
  setupCatalog,
  type DetectorRelease,
  type HubModelSummary,
} from "../detectorReleases";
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

/** A resolved release's total bytes, as compact display text. */
function formatBytes(release: DetectorRelease): string {
  const bytes = detectorBytes(release);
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

/** Resolve a repository's default release, switch to it, and register it in the registry.
 *  The entry is only written once the engine accepted the release, so the switch and the
 *  store agree; the returned entry's id is what the status line reports the size of. */
async function downloadAndAdd(repoId: string): Promise<AddOutcome> {
  let release: DetectorRelease;
  try {
    const shelf = await setupCatalog(repoId, AbortSignal.timeout(30000));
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
  return { ok: true, entry, label: `${entryLabel(entry)} · ${formatBytes(release)}` };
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

  const searchLabel = document.createElement("label");
  searchLabel.htmlFor = "model-registry-search";
  searchLabel.textContent = t("modelRegistrySearchLabel");
  const search = document.createElement("input");
  search.type = "search";
  search.id = searchLabel.htmlFor;
  search.placeholder = t("modelRegistrySearchPlaceholder");
  const searchButton = smallButton("default");
  searchButton.textContent = t("modelRegistrySearch");
  const searchRow = document.createElement("div");
  searchRow.className = "detector-actions";
  searchRow.append(search, searchButton);
  const results = document.createElement("ul");
  results.className = "model-registry-results";

  const linkLabel = document.createElement("label");
  linkLabel.htmlFor = "model-registry-link";
  linkLabel.textContent = t("modelRegistryAddHfLabel");
  const linkBox = document.createElement("input");
  linkBox.type = "url";
  linkBox.id = linkLabel.htmlFor;
  linkBox.placeholder = t("modelRegistryAddHfPlaceholder");
  const linkButton = smallButton("default");
  linkButton.textContent = t("modelRegistryAddHf");
  const linkRow = document.createElement("div");
  linkRow.className = "detector-actions";
  linkRow.append(linkBox, linkButton);
  const note = document.createElement("span");
  note.setAttribute("role", "status");
  note.className = "detector-status";
  host.append(choice, error, searchLabel, searchRow, results, linkLabel, linkRow, note);

  let entries: ModelRegistryEntry[] = [];
  let activeId = defaultEntry.id;
  let busy = false;

  function paint(): void {
    const single = entries.length <= 1;
    select.hidden = single;
    select.disabled = busy || entries.length === 0;
    searchButton.disabled = busy;
    linkButton.disabled = busy;
    select.replaceChildren(...entries.map((e) => new Option(entryLabel(e), e.id)));
    const current = entries.find((e) => e.id === activeId) ?? entries[0];
    select.value = current?.id ?? "";
    active.hidden = single;
    active.textContent = current ? entryLabel(current) : "";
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

  function renderResults(models: HubModelSummary[]): void {
    results.replaceChildren(...models.map((model) => {
      const item = document.createElement("li");
      item.className = "model-registry-result";
      const title = document.createElement("span");
      title.className = "model-registry-id";
      title.textContent = model.id;
      const meta = document.createElement("span");
      meta.className = "model-registry-meta";
      const bits = [
        model.lastModified ? new Date(model.lastModified).toISOString().slice(0, 10) : model.createdAt.slice(0, 10),
        t("modelRegistryDownloads", model.downloads),
      ];
      meta.textContent = bits.join(" · ");
      const add = smallButton("default");
      add.textContent = t("modelRegistryCardAdd");
      add.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        error.textContent = "";
        note.textContent = "";
        paint();
        const out = await downloadAndAdd(model.id);
        busy = false;
        if (out.ok) note.textContent = t("modelRegistryAdded", out.label);
        else error.textContent = out.error;
        await refresh();
      });
      item.append(title, meta, add);
      return item;
    }));
  }

  async function runSearch(): Promise<void> {
    if (busy) return;
    const query = search.value.trim();
    if (!query) { results.replaceChildren(); return; }
    busy = true;
    error.textContent = "";
    note.textContent = "";
    paint();
    try {
      renderResults(await searchDetectorModels(query, AbortSignal.timeout(15000)));
      if (results.childElementCount === 0) error.textContent = t("modelRegistryNoResults");
    } catch {
      error.textContent = t("modelRegistrySearchFailed");
    }
    busy = false;
    paint();
  }

  async function downloadFromLink(): Promise<void> {
    if (busy) return;
    const repoId = repositoryFromHfUrl(linkBox.value);
    if (!repoId) { error.textContent = t("modelRegistryBadHfLink"); return; }
    busy = true;
    error.textContent = "";
    note.textContent = "";
    paint();
    const out = await downloadAndAdd(repoId);
    busy = false;
    if (out.ok) note.textContent = t("modelRegistryAdded", out.label);
    else error.textContent = out.error;
    linkBox.value = "";
    await refresh();
  }

  select.addEventListener("change", async () => {
    if (busy) return;
    const entry = entries.find((e) => e.id === select.value);
    if (!entry) return;
    busy = true;
    error.textContent = "";
    paint();
    const out = await switchRelease(entry.release);
    busy = false;
    if (!out.ok) error.textContent = out.error ?? t("engineSwitchFailed");
    await refresh();
  });

  searchButton.addEventListener("click", runSearch);
  search.addEventListener("keydown", (e) => { if (e.key === "Enter") runSearch(); });
  linkButton.addEventListener("click", downloadFromLink);
  linkBox.addEventListener("keydown", (e) => { if (e.key === "Enter") downloadFromLink(); });

  watchRegistry((next) => { entries = next; paint(); });
  refresh();
  return {
    refresh,
    destroy: () => host.replaceChildren(),
  };
}