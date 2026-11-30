// Copyright 2026 Ix Infrastructure Inc.

// ix-history with Ix Pro: which command lists decisions, and the fields Pro
// prints. Pro 0.2.0 and older have `ix decisions`; newer Pro replaced it with
// `ix decide list`, which must only run when ix has no `decisions` command. The records below are synthetic, shaped like Pro's output;
// nothing here runs a real Ix Pro.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { execute } from "../dist/tools/ix-history.js";

const BRIEFING = {
  revision: null,
  recentDecisions: [{ id: "d0", name: "From the briefing", rationale: "Not filtered by topic" }],
  openBugs: [{ id: "b1", title: "Cache is stale", severity: "high", status: "open" }],
  recentChanges: [{ patchId: "p1", intent: "Ingest the repo", rev: 7, timestamp: "2026-10-02T00:00:00Z" }],
  activeGoals: [{ id: "g1", name: "Ship the importer" }],
  activePlans: [{ id: "pl1", name: "Importer plan" }],
};
const NODES = [
  { id: "d1", kind: "decision", name: "Keep hooks read-only", attrs: { rationale: "Hooks run on every call" } },
];
const UNKNOWN = { exit: 1, stderr: "error: unknown command 'decisions'" };
// Answers, so a call that should not happen shows up only in the call log.
const NEVER = { body: NODES };

/** Run ix-history against a fake ix: `answers` is keyed by command. */
async function history(params, answers) {
  const dir = mkdtempSync(path.join(tmpdir(), "ix-history-"));
  const log = path.join(dir, "calls.log");
  const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
  const cases = Object.entries(answers).map(([command, { body, exit = 0, stderr = "" }]) =>
    `  ${quote(command)}*) ${body === undefined ? ":" : `printf '%s\\n' ${quote(JSON.stringify(body))}`}; ` +
    `printf '%s' ${quote(stderr)} >&2; exit ${exit} ;;`
  );
  const ix = path.join(dir, "ix");
  writeFileSync(
    ix,
    `#!/bin/sh\necho "$*" >> ${quote(log)}\ncase "$*" in\n${cases.join("\n")}\nesac\necho "unexpected: $*" >&2\nexit 3\n`
  );
  chmodSync(ix, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = [dir, "/usr/bin", "/bin"].join(path.delimiter);
  try {
    const output = await execute(params, { directory: dir });
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    return { output, calls };
  } finally {
    process.env.PATH = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Pro is detected with a null revision, and its field names are read", async () => {
  const { output } = await history({}, { briefing: { body: BRIEFING } });
  assert.doesNotMatch(output, /Pro not available|\*\*Revision:\*\*|\(untitled\)|\(no summary\)/);
  assert.match(output, /- From the briefing\n {2}Not filtered by topic/);
  assert.match(output, /- Cache is stale \[high\]/);
  assert.match(output, /- Ingest the repo \(2026-10-02T00:00:00Z\)/);
  assert.match(output, /- Ship the importer \(g1\)/);
  assert.match(output, /- Importer plan \(pl1\)/);
});

test("newer Pro: `ix decide list` runs only after `decisions` is unknown, whatever `include` says", async () => {
  for (const include of [["briefing"], ["decisions"]]) {
    for (const body of [NODES, { decisions: NODES }]) {
      const { output, calls } = await history(
        { topic: "hooks", include },
        { briefing: { body: BRIEFING }, decisions: UNKNOWN, "decide list": { body } }
      );
      assert.match(output, /- Keep hooks read-only\n {2}Hooks run on every call/);
      assert.doesNotMatch(output, /From the briefing|could not be listed/);
      assert.deepEqual(calls, [
        "briefing --format json",
        "decisions --topic hooks --format json",
        "decide list --topic hooks --format json",
      ]);
    }
  }
});

test("Pro 0.2.0: `ix decisions` answers, in either shape, and `ix decide` never runs", async () => {
  for (const body of [NODES, { decisions: NODES }]) {
    const { output, calls } = await history(
      { topic: "hooks" },
      { briefing: { body: BRIEFING }, decisions: { body }, "decide list": NEVER }
    );
    assert.match(output, /- Keep hooks read-only/);
    assert.deepEqual(calls, ["briefing --format json", "decisions --topic hooks --format json"]);
  }
});

test("no decisions on a topic is none, not the briefing's", async () => {
  const { output, calls } = await history(
    { topic: "hooks", include: ["decisions"] },
    { briefing: { body: BRIEFING }, decisions: { body: [] }, "decide list": NEVER }
  );
  assert.match(output, /\*\*Recent decisions:\*\* none/);
  assert.doesNotMatch(output, /From the briefing/);
  assert.equal(calls.length, 2);
});

test("any other error is shown and `ix decide` never runs", async () => {
  const record = { error: "backend_unreachable", message: "no backend" };
  for (const [answer, shown] of [
    [{ exit: 1, body: record }, /could not be listed — no backend/],
    [{ body: record }, /could not be listed — no backend/],
    [{ exit: 1, stderr: "error: unknown option '--topic'" }, /could not be listed — error: unknown option '--topic'/],
    [{ exit: 1, stderr: "error: unknown command 'decision'" }, /could not be listed — error: unknown command 'decision'/],
  ]) {
    const { output, calls } = await history(
      { topic: "hooks" },
      { briefing: { body: BRIEFING }, decisions: answer, "decide list": NEVER }
    );
    assert.match(output, shown);
    assert.match(output, /not filtered by topic\.\n/);
    assert.match(output, /- From the briefing/);
    assert.deepEqual(calls, ["briefing --format json", "decisions --topic hooks --format json"]);
  }
});

test("an error from `ix decide list` is shown too", async () => {
  const { output } = await history(
    { topic: "hooks" },
    {
      briefing: { body: BRIEFING },
      decisions: UNKNOWN,
      "decide list": { exit: 1, body: { error: "backend_unreachable", message: "no backend" } },
    }
  );
  assert.match(output, /could not be listed — no backend/);
  assert.match(output, /- From the briefing/);
});

test("without Pro it says so and lists nothing", async () => {
  const { output, calls } = await history(
    { topic: "hooks" },
    { briefing: { exit: 1, stderr: "The 'briefing' command requires Ix Pro." } }
  );
  assert.match(output, /\*\*Ix Pro not available\.\*\*/);
  assert.deepEqual(calls, ["briefing --format json"]);
});
