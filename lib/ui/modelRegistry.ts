// lib/ui/modelRegistry.ts — the Settings control for the detector model registry: pick the
// active model from the entries the person added (plus the pinned release), add a new
// detector-release.json-shaped manifest, and remove an entry. The switch reaches the engine
// in use through the existing seam only: the in-browser engine via chooseEngine (which
// restarts it on the chosen release), the local engine via models.select. No new transport.
//
// The registry stores what the engines already validate (lib/modelRegistry.ts); this page
// only renders it and routes a selection.
import { t } from "../i18n";
import { readEngine, chooseEngine } from "../backend/engineChoice";
import { requestComponent } from "../backend/nativeClient";
import { defaultRelease, restoreRelease, validRelease, type DetectorRelease } from "../detectorReleases";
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

/** A pasted manifest, read and revalidated against the current validators, or null. */
function parseManifest(text: string): DetectorRelease | null {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  try {
    const release = restoreRelease(parsed);
    return validRelease(release) ? release : null;
  } catch { return null; }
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
  const addLabel = document.createElement("label");
  addLabel.htmlFor = "model-registry-add";
  addLabel.textContent = t("modelRegistryAddLabel");
  const add = document.createElement("textarea");
  add.id = addLabel.htmlFor;
  add.rows = 5;
  add.placeholder = '{"schema_version":1,"repository":"cal-data-audit/anagram-detector",…}';
  const addNote = document.createElement("span");
  addNote.setAttribute("role", "status");
  const addButton = document.createElement("button");
  addButton.type = "button";
  addButton.className = "btn";
  addButton.textContent = t("modelRegistryAdd");
  const form = document.createElement("div");
  form.className = "detector-actions";
  form.append(addButton);
  host.append(choice, error, addLabel, add, addNote, form);

  let entries: ModelRegistryEntry[] = [];
  let activeId = defaultEntry.id;
  let busy = false;

  function paint(): void {
    const single = entries.length <= 1;
    select.hidden = single;
    select.disabled = busy || entries.length === 0;
    addButton.disabled = busy;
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
      e.release.release === defaultRelease.release && e.release.revision === defaultRelease.revision)?.id
      ?? (reported ? entries.find((e) => e.id === reported)?.id ?? defaultEntry.id : defaultEntry.id);
    paint();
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

  addButton.addEventListener("click", async () => {
    if (busy) return;
    const release = parseManifest(add.value);
    if (!release) { addNote.textContent = t("modelRegistryBadManifest"); return; }
    busy = true;
    addButton.disabled = true;
    addNote.textContent = "";
    const entry: ModelRegistryEntry = {
      id: `${release.release}@${release.revision}`,
      label: release.release,
      release,
    };
    await addRegistryEntry(entry);
    add.value = "";
    addNote.textContent = t("modelRegistryAdded", entryLabel(entry));
    busy = false;
    await refresh();
  });

  watchRegistry((next) => { entries = next; paint(); });
  refresh();
  return {
    refresh,
    destroy: () => host.replaceChildren(),
  };
}