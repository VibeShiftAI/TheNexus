import test from "node:test";
import assert from "node:assert/strict";

import {
  PURPOSE_NOT_DECLARED,
  UNNAMED_AGENT,
  agentRunLookupFromBoard,
  agentRunSentence,
  describeAgentRun,
  parseAgentRun,
  startedClock,
  subjectHref,
} from "../agent-run";
import { taskActivityHref } from "../bridge-activity";

// Task a17b5209 (2026-12-07): a system agent run read "unknown" on the dispatch
// panel. Its caller now declares what it is doing on the run record
// (`agentRun`), and the panel reads that record alone.

const DOCUMENT_ID = "doc-7f3a91c2-5b44-4e0f-9d1a-2c6b8e0f1a77";
const PROJECT_ID = "proj-bowery-0001";

const documentDecisions = {
  agent: "document-decisions",
  purpose: {
    summary: "Carry out Robert's answers to the decisions in a document he reviewed",
    subject: { kind: "document", id: DOCUMENT_ID, title: "Bowery Princes site design", projectId: PROJECT_ID },
    trigger: "Robert finished his review and answered the open decisions",
  },
};

test("a declared purpose reads as the agent, what it is doing, the subject with its link, the project and what started it", () => {
  const view = describeAgentRun(documentDecisions, agentRunLookupFromBoard([{ id: PROJECT_ID, name: "Bowery Princes" }]));
  assert.deepEqual(view, {
    agent: "document-decisions",
    summary: "Carry out Robert's answers to the decisions in a document he reviewed",
    declared: true,
    subject: { kind: "Document", label: "Bowery Princes site design", href: `/documents/${encodeURIComponent(DOCUMENT_ID)}` },
    project: { kind: "Project", label: "Bowery Princes", href: `/project/${PROJECT_ID}` },
    trigger: "Robert finished his review and answered the open decisions",
  });
  assert.equal(agentRunSentence(view),
    "document-decisions agent: Carry out Robert's answers to the decisions in a document he reviewed; "
    + "Document: Bowery Princes site design; project Bowery Princes; "
    + "started because Robert finished his review and answered the open decisions");
});

test("an undeclared purpose says so and names the agent; nothing reads \"unknown\"", () => {
  for (const raw of [
    { agent: "morning-routine", purpose: null },
    { agent: "morning-routine" },
    { agent: "morning-routine", purpose: { summary: "   " } },
    { agent: "morning-routine", purpose: "plan the day" },
  ]) {
    const view = describeAgentRun(raw);
    assert.equal(view.agent, "morning-routine");
    assert.equal(view.summary, PURPOSE_NOT_DECLARED);
    assert.equal(view.declared, false);
    assert.equal(view.subject, null);
    assert.doesNotMatch(agentRunSentence(view), /unknown/i);
  }
  // A run with no agent record at all (a Praxis from before this change) still says what is known.
  for (const raw of [undefined, null, {}, { agent: "" }, "document-decisions", []]) {
    const view = describeAgentRun(raw);
    assert.equal(view.agent, UNNAMED_AGENT);
    assert.equal(view.summary, PURPOSE_NOT_DECLARED);
    assert.equal(view.declared, false);
    assert.doesNotMatch(agentRunSentence(view), /unknown/i);
  }
});

test("only the declared record is read: no subject is made up from a title or id the record does not carry", () => {
  const view = describeAgentRun({ agent: "hitl-resolution", purpose: { summary: "Continue a task with Robert's answer" } });
  assert.equal(view.subject, null);
  assert.equal(view.project, null);
  assert.equal(view.trigger, null);
  // An unknown subject kind is dropped, not guessed at.
  const odd = parseAgentRun({ agent: "x", purpose: { summary: "y", subject: { kind: "spreadsheet", id: "s1" } } });
  assert.deepEqual(odd, { agent: "x", purpose: { summary: "y" } });
});

test("the board fills in a task's title and a project's name for the ids the caller declared; without them the whole id stands in", () => {
  const raw = { agent: "wakeup", purpose: { summary: "Dispatch this scheduled task", subject: { kind: "task", id: "0b6c41d2-aaaa-bbbb", projectId: "p-123456789" } } };
  const board = agentRunLookupFromBoard([{ id: "p-123456789", name: "Praxis", tasks: [{ id: "0b6c41d2-aaaa-bbbb", title: "Fix the dashboard gap" }] }]);
  const named = describeAgentRun(raw, board);
  assert.deepEqual(named.subject, { kind: "Task", label: "Fix the dashboard gap", href: taskActivityHref("0b6c41d2-aaaa-bbbb") });
  assert.deepEqual(named.project, { kind: "Project", label: "Praxis", href: "/project/p-123456789" });
  // Without a name, the whole declared id stands in: never cut short.
  const bare = describeAgentRun(raw);
  assert.equal(bare.subject?.label, "0b6c41d2-aaaa-bbbb");
  assert.equal(bare.project?.label, "p-123456789");
  const id = "8d41c0f2-3a5e-4b7d-9c21-6f0e2a9b7c13";
  const projectId = "c11f3f92-0645-4746-a7d3-0b0722e5a2d3";
  const long = describeAgentRun({ agent: "document-decisions", purpose: { summary: "s", subject: { kind: "document", id, projectId } } });
  assert.deepEqual(long.subject, { kind: "Document", label: id, href: `/documents/${id}` });
  assert.deepEqual(long.project, { kind: "Project", label: projectId, href: `/project/${projectId}` });
  // A declared title wins over the board's.
  const titled = describeAgentRun({ agent: "a", purpose: { summary: "s", subject: { kind: "task", id: "0b6c41d2-aaaa-bbbb", title: "Declared title" } } }, board);
  assert.equal(titled.subject?.label, "Declared title");
});

test("each subject kind links to its own dashboard page, and kinds without a page get no link", () => {
  assert.equal(subjectHref({ kind: "task", id: "t1" }), taskActivityHref("t1"));
  assert.equal(subjectHref({ kind: "document", id: "d 1" }), "/documents/d%201");
  assert.equal(subjectHref({ kind: "project", id: "p1" }), "/project/p1");
  assert.equal(subjectHref({ kind: "question", id: "hitl-9" }), "/inbox#hitl-9");
  assert.equal(subjectHref({ kind: "mail-draft", id: "m1" }), "/mail?draft=m1");
  for (const kind of ["questionnaire", "service", "schedule", "wakeup"] as const) {
    assert.equal(subjectHref({ kind, id: "x" }), null, kind);
  }
  assert.equal(subjectHref({ kind: "document" }), null);
  const service = describeAgentRun({ agent: "recovery", purpose: { summary: "Find out why TheNexus is down and bring it back", subject: { kind: "service", id: "TheNexus", title: "TheNexus" } } });
  assert.deepEqual(service.subject, { kind: "Service", label: "TheNexus", href: null });
});

test("the start time is a clock time, or null when Praxis sent none", () => {
  const at = "2026-12-07T19:05:00.000Z";
  assert.equal(startedClock(at), new Date(Date.parse(at)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  assert.equal(startedClock(null), null);
  assert.equal(startedClock(undefined), null);
  assert.equal(startedClock("not a date"), null);
});
