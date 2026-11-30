import { describe, expect, it } from "vitest";
import { REFUSAL_META_KEY, refusalResult } from "../../../src/tools/assessment/refusal.js";

describe("refusalResult", () => {
  const check = {
    ok: false as const,
    expected: "the dossier present at its canonical path",
    observed: "not present",
    evidence: [{ source: "drive" as const, target: "A/B/d.md", found: "not found" }],
    nextStep: 'Save the dossier with save_assessment_artifact (kind "dossier"), then call this tool again.',
  };

  it("ends the text with the next step, after saying nothing was written", () => {
    const result = refusalResult("record_findings", "findings", "ASM-2026-00002", check);
    const text = (result.content[0] as { text: string }).text;

    expect(text.endsWith(`Nothing was written. Next: ${check.nextStep}`)).toBe(true);
  });

  it("carries the next step in the structured refusal too", () => {
    const result = refusalResult("record_findings", "findings", "ASM-2026-00002", check);

    expect((result._meta as Record<string, Record<string, unknown>>)[REFUSAL_META_KEY]).toMatchObject({ nextStep: check.nextStep });
  });
});
