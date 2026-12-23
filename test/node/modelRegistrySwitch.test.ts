// test/node/modelRegistrySwitch.test.ts — switching the active model to a registry entry
// routes through the existing engine seam: the local engine via models.select, the
// in-browser engine via chooseEngine. No new transport.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultRelease } from "../../lib/detectorReleases";

const calls = vi.hoisted(() => ({
  engine: "inbrowser" as "native" | "inbrowser" | null,
  choose: [] as unknown[],
  modelSelect: [] as unknown[],
  nativeReply: { kind: "ok" } as { kind: "ok" } | { kind: "rejected"; message: string },
}));

vi.mock("../../lib/backend/engineChoice", () => ({
  readEngine: () => Promise.resolve(calls.engine),
  chooseEngine: (...args: unknown[]) => { calls.choose.push(args); return Promise.resolve({ ok: true }); },
}));
vi.mock("../../lib/backend/nativeClient", () => ({
  requestComponent: (op: string, payload: unknown) => { if (op === "models.select") calls.modelSelect.push(payload); return Promise.resolve(calls.nativeReply); },
}));

import { switchRelease } from "../../lib/ui/modelRegistry";

beforeEach(() => { calls.choose = []; calls.modelSelect = []; calls.engine = "inbrowser"; });

describe("switching to a registry entry", () => {
  it("routes to the in-browser engine through chooseEngine with the release", async () => {
    calls.engine = "inbrowser";
    const out = await switchRelease(defaultRelease);
    expect(out.ok).toBe(true);
    expect(calls.choose.some((a) => (a as unknown[])[3] === defaultRelease)).toBe(true);
    expect(calls.modelSelect).toHaveLength(0);
  });

  it("routes to the local engine through models.select with the release", async () => {
    calls.engine = "native";
    const out = await switchRelease(defaultRelease);
    expect(out.ok).toBe(true);
    expect(calls.modelSelect).toEqual([{ release: defaultRelease }]);
    expect(calls.choose).toHaveLength(0);
  });

  it("reports failure when the local engine rejects the select", async () => {
    calls.engine = "native";
    calls.nativeReply = { kind: "rejected", message: "nope" };
    const out = await switchRelease(defaultRelease);
    expect(out.ok).toBe(false);
  });

  it("reports failure with no engine chosen", async () => {
    calls.engine = null;
    const out = await switchRelease(defaultRelease);
    expect(out.ok).toBe(false);
  });
});