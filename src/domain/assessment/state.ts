/**
 * What a lifecycle tool knows about one assessment after reading the lists
 * and the drive, and the preconditions it evaluates over that. Pure: the
 * reading is in src/tools/assessment/read-state.ts, the deciding is here, so
 * every refusal message can be tested against a state object with no tenant.
 *
 * A precondition failure carries evidence: what was read, from where, and
 * what it said. The agent and the operator see the same facts, which is what
 * the spec asks of a refusal.
 */
import { fileNameOf } from "./templates.js";

export interface AssessmentColumns {
  assessmentId: string; vendorFolder: string; scope: string; status: string;
  state: string; disposition: string; risk: string; summary: string;
}

export interface AssessmentRecord {
  itemId: string;
  etag: string | undefined;
  assessmentId: string | undefined;
  /** The list item's Title, which the module writes as the vendor's display name. */
  vendorTitle: string | undefined;
  vendorFolder: string | undefined;
  scope: string | undefined;
  status: string | undefined;
  state: string | undefined;
  disposition: string | undefined;
  risk: string | undefined;
  summary: string | undefined;
}

/** A record found by its assessment id, which it therefore carries. */
export type IdentifiedAssessmentRecord = AssessmentRecord & { assessmentId: string };

export interface ArtifactPresence {
  kind: string;
  path: string;
  /** True only for a file whose name is exactly the one the template renders. */
  present: boolean;
  /** Set only when present. */
  eTag: string | undefined;
  /** Set only when present. */
  size: number | undefined;
  /**
   * What the path lookup answered when it was not that file: a folder, or a
   * file under another name, which SharePoint returns for a path differing
   * only by case. Undefined when the path is empty or holds the file, so a
   * refusal can say what is there instead of calling the path not found.
   */
  occupant?: { name: string; isFolder: boolean };
}

export interface AssessmentState {
  record: AssessmentRecord | undefined;
  rootPath: string | undefined;
  /**
   * Why rootPath is undefined, for example "item 7 has no Title", set exactly
   * when it is. The drive was not read in that case, so a refusal must name
   * the missing field rather than report a folder as not found.
   */
  rootPathUnavailable?: string;
  rootPresent: boolean;
  artifacts: ArtifactPresence[];
}

export interface Evidence {
  source: "list" | "drive";
  target: string;
  found: string;
}

/**
 * `nextStep` is the one useful move after a refusal, for the agent to take or
 * to hand to a person. A refusal that only names what is missing leaves an
 * agent to retry the same call or give up, and one that does not say a move
 * is a person's leaves it looking for a way round.
 */
export type Precondition = { ok: true } | { ok: false; expected: string; observed: string; evidence: Evidence[]; nextStep: string };

const RETRY = "then call this tool again.";
const PATH_FIELD_NEXT_STEP = "Stop and tell a person: the assessment item is missing a field its workspace path needs, and this server does not repair it.";
// open_assessment finds an assessment in progress or provisional for the same vendor and scope,
// reads its root and subfolders live and creates any that are missing. A save or findings call only
// reaches the root check once the status check has passed, so the assessment is one it finds.
const ROOT_NEXT_STEP =
  "Call open_assessment with this assessment's vendor and scope (get_assessment shows both): it recreates missing workspace folders and creates nothing else. Then call this tool again.";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function recordFromFields(fields: Record<string, unknown>, itemId: string, etag: string | undefined, columns: AssessmentColumns): AssessmentRecord {
  return {
    itemId,
    etag,
    assessmentId: text(fields[columns.assessmentId]),
    vendorTitle: text(fields.Title),
    vendorFolder: text(fields[columns.vendorFolder]),
    scope: text(fields[columns.scope]),
    status: text(fields[columns.status]),
    state: text(fields[columns.state]),
    disposition: text(fields[columns.disposition]),
    risk: text(fields[columns.risk]),
    summary: text(fields[columns.summary]),
  };
}

/** Logical field values to the list's internal column names; only the keys given are written. */
export function fieldsFor(columns: AssessmentColumns, values: Partial<Record<keyof AssessmentColumns, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) out[columns[key as keyof AssessmentColumns]] = value;
  }
  return out;
}

export function requireRecord(state: AssessmentState, lookedUp: string): Precondition {
  if (state.record !== undefined) return { ok: true };
  return {
    ok: false,
    expected: "an assessment item matching the id given",
    observed: "no item matched",
    evidence: [{ source: "list", target: lookedUp, found: "no item" }],
    nextStep: "Check the id with get_assessment, which lists assessments by vendor or by status. To start a new one, use open_assessment.",
  };
}

/**
 * The item's status is one of those given, named in the refusal in the order
 * given. `open` lists the statuses the lifecycle can still move on from; a
 * status outside it is an ending, and the next step says so rather than
 * sending the agent to look for a way to reopen it.
 */
export function requireStatus(state: AssessmentState, allowed: readonly string[], labels: StatusLabels): Precondition {
  const record = state.record;
  if (record === undefined) return requireRecord(state, "the assessments list");
  if (record.status !== undefined && allowed.includes(record.status)) return { ok: true };
  const expected = `status ${allowed.map((label) => `"${label}"`).join(" or ")}`;
  const observed = record.status === undefined ? "no status value" : `status "${record.status}"`;
  return {
    ok: false,
    expected,
    observed,
    evidence: [{ source: "list", target: `assessments item ${record.itemId}`, found: record.status ?? "(empty)" }],
    nextStep: statusNextStep(record.status, expected, labels),
  };
}

/**
 * Only the completed label is an ending. open_assessment finds an assessment
 * only in progress or provisional, so advising a new one is right for a
 * completed assessment and wrong for any other status: a status set by hand,
 * or a label renamed in the profile, would get a duplicate for the same work.
 */
function statusNextStep(status: string | undefined, expected: string, labels: StatusLabels): string {
  if (status !== undefined && status === labels.completed) {
    return `The assessment is "${status}" and this server does not reopen it. If more work is needed, open a new assessment with open_assessment.`;
  }
  if (status === labels.inProgress || (status !== undefined && status === labels.provisional)) {
    return `This step needs ${expected}, and the assessment is "${status}", so do not repeat this call. get_assessment reports which steps are ready.`;
  }
  return `The assessment's status is ${status === undefined ? "empty" : `"${status}"`}, which is not one of this workflow's labels. Stop and tell a person.`;
}

/** The profile's status labels. A precondition that names an ending needs the completed one. */
export interface StatusLabels {
  inProgress: string;
  provisional?: string;
  completed?: string;
}

export function requireInProgress(state: AssessmentState, labels: StatusLabels): Precondition {
  return requireStatus(state, [labels.inProgress], labels);
}

export function requireRoot(state: AssessmentState): Precondition {
  if (state.rootPresent) return { ok: true };
  if (state.rootPath === undefined) {
    const reason = state.rootPathUnavailable ?? "the state carries no root path";
    return {
      ok: false,
      expected: "the workspace root folder present",
      observed: `the root path could not be computed: ${reason}`,
      evidence: [{ source: "list", target: state.record === undefined ? "the assessments list" : `assessments item ${state.record.itemId}`, found: reason }],
      nextStep: PATH_FIELD_NEXT_STEP,
    };
  }
  return {
    ok: false,
    expected: "the workspace root folder present",
    observed: "the folder was not found",
    evidence: [{ source: "drive", target: state.rootPath, found: "not found" }],
    nextStep: ROOT_NEXT_STEP,
  };
}

/**
 * How a missing artifact can be supplied, which decides its next step: the
 * agent saves it, a person places it because it is produced outside this
 * server, or a person deals with it because the status no longer accepts a
 * save (completion is reached from provisional, where a save is refused).
 */
export type ArtifactRemedy = "save" | "place" | "unsaveable";

export function requireArtifact(state: AssessmentState, kind: string, remedy: ArtifactRemedy = "save"): Precondition {
  const artifact = state.artifacts.find((entry) => entry.kind === kind);
  if (artifact === undefined) {
    // No root path means the drive was never read, so the state holds no artifact of any kind. That
    // is a refusal about the item, and must not reach the throw below, which blames the profile.
    if (state.record === undefined) return requireRecord(state, "the assessments list");
    if (state.rootPath === undefined) {
      const reason = state.rootPathUnavailable ?? "the state carries no root path";
      return {
        ok: false,
        expected: `the ${kind} present at its canonical path`,
        observed: `the ${kind} path could not be computed: ${reason}`,
        evidence: [{ source: "list", target: `assessments item ${state.record.itemId}`, found: reason }],
        nextStep: PATH_FIELD_NEXT_STEP,
      };
    }
    throw new Error(`The state carries no artifact kind "${kind}"; the profile's artifacts decide which kinds exist.`);
  }
  if (artifact.present) return { ok: true };
  if (artifact.occupant !== undefined) {
    const expectedName = fileNameOf(artifact.path);
    const { name, isFolder } = artifact.occupant;
    return {
      ok: false,
      expected: `the ${kind} present at its canonical path`,
      observed: isFolder ? "not present: a folder is at the path" : `not present: the path answered a file named "${name}", not "${expectedName}"`,
      evidence: [{ source: "drive", target: artifact.path, found: `${isFolder ? "a folder" : "a file"} named "${name}"` }],
      nextStep: isFolder
        ? `Ask a person to move the folder "${name}" away from "${artifact.path}", ${RETRY}`
        : `Ask a person to rename the file "${name}" to "${expectedName}" in place, ${RETRY}`,
    };
  }
  return {
    ok: false,
    expected: `the ${kind} present at its canonical path`,
    observed: "not present",
    evidence: [{ source: "drive", target: artifact.path, found: "not found" }],
    nextStep:
      remedy === "place"
        ? `The ${kind} is produced outside this server. Ask a person to place it at "${artifact.path}", check it with verify_publication (kind "${kind}"), ${RETRY}`
        : remedy === "unsaveable"
          ? `The ${kind} is missing from "${artifact.path}", and the assessment's status does not accept a save. Stop and tell a person.`
          : `Save the ${kind} with save_assessment_artifact (kind "${kind}"), ${RETRY}`,
  };
}

export function allOf(...checks: Precondition[]): Precondition {
  return checks.find((check) => !check.ok) ?? { ok: true };
}

/**
 * The part of a profile's lifecycle the preconditions read: its status labels
 * and which artifact kinds each stage waits on. The kinds are the profile's.
 * Nothing here knows the word dossier or publication; vendor risk gates on
 * those two by the profile schema's defaults, and a client onboarding or an
 * incident record gates on its own.
 */
export interface LifecycleRules {
  status: { inProgress: string; provisional: string; completed?: string };
  gates: { findings: readonly string[]; provisional: readonly string[]; completed: readonly string[] };
  /** The kinds produced outside the server. Absent means none. */
  external?: readonly string[];
}

function requireGate(state: AssessmentState, rules: Pick<LifecycleRules, "external" | "status">, kind: string): Precondition {
  if (rules.external?.includes(kind) === true) return requireArtifact(state, kind, "place");
  return requireArtifact(state, kind, state.record?.status === rules.status.inProgress ? "save" : "unsaveable");
}

/**
 * What each lifecycle tool requires before it writes, stated once. The tool
 * evaluates its own function here and get_assessment reports all of them, so
 * the report of what a tool would do is the tool's own decision over the same
 * state and cannot drift from it. `lookedUp` names where the item was looked
 * for, for the evidence of an item that was not found.
 */
export function savePrecondition(state: AssessmentState, rules: Pick<LifecycleRules, "status">, lookedUp: string): Precondition {
  return allOf(requireRecord(state, lookedUp), requireInProgress(state, rules.status), requireRoot(state));
}

export function findingsPrecondition(state: AssessmentState, rules: LifecycleRules, lookedUp: string): Precondition {
  return allOf(requireRecord(state, lookedUp), requireInProgress(state, rules.status), ...rules.gates.findings.map((kind) => requireGate(state, rules, kind)));
}

export type TransitionTarget = "completed" | "provisional";

/**
 * Completion is reached from in progress or from provisional. Ruled
 * 2026-11-17: provisional is not an end state. It is where an assessment
 * waits for its publication, and one that could never leave it could only be
 * finished by opening a second assessment for the same work. Provisional
 * itself is still entered only from in progress, and the other lifecycle
 * tools still require in progress.
 */
export function transitionPrecondition(state: AssessmentState, rules: LifecycleRules, target: TransitionTarget, lookedUp: string): Precondition {
  return allOf(
    requireRecord(state, lookedUp),
    target === "completed" ? requireStatus(state, [rules.status.inProgress, rules.status.provisional], rules.status) : requireInProgress(state, rules.status),
    ...rules.gates[target].map((kind) => requireGate(state, rules, kind)),
  );
}

export interface ActionReadiness {
  tool: "save_assessment_artifact" | "record_findings" | "transition_assessment";
  /** The status a transition would move to; absent for the other tools. */
  target?: TransitionTarget;
  ready: boolean;
  expected?: string;
  observed?: string;
  evidence?: Evidence[];
  nextStep?: string;
}

/**
 * Each lifecycle tool's precondition over one state, in the order a workflow
 * calls them. It says what the precondition found, which is not the whole of
 * what a call does: a save still refuses a kind the profile does not name and
 * a path something else occupies, and every tool reads the state again when it
 * is called.
 */
export function lifecycleReadiness(state: AssessmentState, rules: LifecycleRules, lookedUp: string): ActionReadiness[] {
  const entry = (tool: ActionReadiness["tool"], check: Precondition, target?: TransitionTarget): ActionReadiness => ({
    tool,
    ...(target === undefined ? {} : { target }),
    ready: check.ok,
    ...(check.ok ? {} : { expected: check.expected, observed: check.observed, evidence: check.evidence, nextStep: check.nextStep }),
  });
  return [
    entry("save_assessment_artifact", savePrecondition(state, rules, lookedUp)),
    entry("record_findings", findingsPrecondition(state, rules, lookedUp)),
    entry("transition_assessment", transitionPrecondition(state, rules, "provisional", lookedUp), "provisional"),
    entry("transition_assessment", transitionPrecondition(state, rules, "completed", lookedUp), "completed"),
  ];
}

/**
 * Why the workspace paths cannot be rendered for this record, or undefined
 * when they can. Checked in the order the templates need the values, so the
 * reason names the first field missing.
 */
export function rootPathUnavailable(record: AssessmentRecord | undefined): string | undefined {
  if (record === undefined) return "no assessment item was found";
  if (record.assessmentId === undefined) return `item ${record.itemId} has no assessment id`;
  if (record.vendorTitle === undefined) return `item ${record.itemId} has no Title`;
  if (record.vendorFolder === undefined) return `item ${record.itemId} has no vendor folder`;
  return undefined;
}
