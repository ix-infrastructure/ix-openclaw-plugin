// Copyright 2026 Ix Infrastructure Inc.

import { IxCommandError, runIxJson, ToolContext, toolDirectory } from "./base.ts";

export const name = "ix-history";
export const description =
  "Get change history, recorded decisions, and known bugs for a symbol or workspace. Requires Ix Pro. Returns empty results gracefully if Pro is unavailable.";

export const parameters = {
  type: "object",
  properties: {
    topic: {
      type: "string",
      description: "Optional: symbol or topic to filter history/decisions to.",
    },
    include: {
      type: "array",
      items: {
        type: "string",
        enum: ["decisions", "bugs", "changes", "briefing"],
      },
      description: "What to fetch. Default: ['briefing']",
      default: ["briefing"],
    },
  },
  required: [],
} as const;

interface Params {
  topic?: string;
  include?: Array<"decisions" | "bugs" | "changes" | "briefing">;
}

export async function execute(params: Params, context: ToolContext): Promise<string> {
  const dir = toolDirectory(context);
  const include = params.include ?? ["briefing"];

  // Pro is there when `ix briefing` succeeds. Not when it has a `revision`:
  // that is null until something has been ingested.
  let proAvailable = false;
  let briefingData: Briefing = {};
  try {
    const parsed = await runIxJson<unknown>(["briefing", "--format", "json"], { cwd: dir });
    if (isRecord(parsed) && typeof parsed.error !== "string") {
      proAvailable = true;
      briefingData = parsed;
    }
  } catch {
    // Pro not available.
  }

  if (!proAvailable) {
    return [
      `## ix-history${params.topic ? `: ${params.topic}` : ""}`,
      "",
      "**Ix Pro not available.** History, decisions, and bug tracking require Ix Pro.",
      "",
      "_Graph-based features (ix-query, ix-neighbors, ix-impact, ix-map) work without Pro._",
    ].join("\n");
  }

  const sections = [
    `## ix-history${params.topic ? `: ${params.topic}` : ""}`,
    "",
  ];
  if (briefingData.revision != null) sections.push(`**Revision:** ${briefingData.revision}`, "");

  if (include.includes("decisions") || include.includes("briefing")) {
    const found = params.topic ? await fetchDecisions(params.topic, dir) : null;
    sections.push(formatDecisions(found ?? rows<Decision>(briefingData.recentDecisions)));
  }

  if (include.includes("bugs") || include.includes("briefing")) {
    sections.push(formatBugs(rows<Bug>(briefingData.openBugs)));
  }
  if (include.includes("changes") || include.includes("briefing")) {
    sections.push(formatChanges(rows<Change>(briefingData.recentChanges)));
  }
  if (include.includes("briefing")) {
    const goals = rows<Named>(briefingData.activeGoals);
    const plans = rows<Plan>(briefingData.activePlans);
    if (goals.length > 0) sections.push(formatGoals(goals));
    if (plans.length > 0) sections.push(formatPlans(plans));
  }

  return sections.join("\n");
}

/** The `ix briefing --format json` fields this tool reads. */
interface Briefing {
  revision?: unknown;
  recentDecisions?: unknown;
  openBugs?: unknown;
  recentChanges?: unknown;
  activeGoals?: unknown;
  activePlans?: unknown;
}

// Ix Pro names most records with `name`, bugs with `title`; a listed decision
// is a graph node, with its rationale under `attrs`.
type Named = { name?: string; title?: string; id?: string; attrs?: { title?: string; rationale?: string } | null };
type Decision = Named & { rationale?: string; summary?: string; date?: string };
type Bug = Named & { severity?: string; affects?: string };
type Plan = Named & { status?: string };
type Change = { intent?: string | null; summary?: string; timestamp?: string | null; date?: string; author?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The records in a list field; none when the field is null, missing or not a list. */
function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value.filter(isRecord) as T[]) : [];
}

function titleOf(record: Named): string {
  return record.title || record.name || record.attrs?.title || "(untitled)";
}

/**
 * The decisions on `topic`, or null when they could not be listed, so the
 * caller can fall back to the briefing's.
 *
 * Ix Pro after 0.2.0 lists them with `ix decide list`; 0.2.0 and older have
 * only `ix decisions`. Pro 0.2.0's `decide` records a decision, but this call
 * cannot: it requires `--rationale` and has no `--topic`, so ix rejects it.
 * Both commands print a bare array; `{"decisions": [...]}` is accepted too.
 */
async function fetchDecisions(topic: string, dir: string): Promise<Decision[] | null> {
  for (const command of [["decide", "list"], ["decisions"]]) {
    try {
      const parsed = await runIxJson<unknown>([...command, "--topic", topic, "--format", "json"], { cwd: dir });
      const list = isRecord(parsed) ? parsed.decisions : parsed;
      if (Array.isArray(list)) return rows<Decision>(list);
    } catch (error) {
      // A hung backend would hang the second command as well.
      if (error instanceof IxCommandError && error.timedOut) return null;
    }
  }
  return null;
}

function formatDecisions(decisions: Decision[]): string {
  if (decisions.length === 0) return "**Recent decisions:** none\n";
  const lines = [`**Recent decisions** (${decisions.length}):`];
  for (const decision of decisions.slice(0, 5)) {
    lines.push(`- ${titleOf(decision)}${decision.date ? ` — ${decision.date}` : ""}`);
    const why = decision.summary || decision.rationale || decision.attrs?.rationale;
    if (why) lines.push(`  ${why}`);
  }
  return lines.join("\n") + "\n";
}

function formatBugs(bugs: Bug[]): string {
  if (bugs.length === 0) return "**Open bugs:** none\n";
  const lines = [`**Open bugs** (${bugs.length}):`];
  for (const bug of bugs.slice(0, 5)) {
    lines.push(
      `- ${titleOf(bug)}${bug.severity ? ` [${bug.severity}]` : ""}${bug.affects ? ` — affects \`${bug.affects}\`` : ""}`
    );
  }
  return lines.join("\n") + "\n";
}

function formatChanges(changes: Change[]): string {
  if (changes.length === 0) return "**Recent changes:** none\n";
  const lines = [`**Recent changes** (${changes.length}):`];
  for (const change of changes.slice(0, 5)) {
    const when = change.date || change.timestamp;
    lines.push(
      `- ${change.summary || change.intent || "(no summary)"}${change.author ? ` by ${change.author}` : ""}${when ? ` (${when})` : ""}`
    );
  }
  return lines.join("\n") + "\n";
}

function formatGoals(goals: Named[]): string {
  const lines = ["**Active goals:**"];
  for (const goal of goals) {
    lines.push(`- ${titleOf(goal)}${goal.id ? ` (${goal.id})` : ""}`);
  }
  return lines.join("\n") + "\n";
}

function formatPlans(plans: Plan[]): string {
  const lines = ["**Active plans:**"];
  for (const plan of plans) {
    lines.push(
      `- ${titleOf(plan)}${plan.id ? ` (${plan.id})` : ""}${plan.status ? ` [${plan.status}]` : ""}`
    );
  }
  return lines.join("\n") + "\n";
}
