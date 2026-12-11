// The project page's one collapse mechanism: hooks/use-section-collapse.ts
// (state, storage) with components/section-collapse.tsx (header control and
// body), and the sections that use it.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import {
  useProjectSectionCollapse,
  sectionCollapseStorageKey,
  readSectionCollapsed,
} from "../../hooks/use-section-collapse.ts";
import { SectionCollapseToggle, SectionCollapseBody } from "../section-collapse.tsx";
import { HudPanel } from "../bridge/hud.tsx";
import { ProjectIntakePanel } from "../project-intake/panel.tsx";
import { ProjectNotes } from "../project-notes.tsx";
import { TaskArchive } from "../task-archive.tsx";
import { ActivityReport } from "../project-brief/activity-report.tsx";

/** A stand-in page: two sections built only from the shared hook, toggle and body. */
function Sections({ projectId, defaults = {} }) {
  const section = useProjectSectionCollapse(projectId);
  return createElement(
    "div",
    null,
    ["alpha", "beta"].map((id) => {
      const collapse = section(id, `Section ${id}`, { defaultCollapsed: defaults[id] });
      return createElement(
        "section",
        { key: id, "data-section": id },
        createElement("h2", null, `Section ${id}`),
        createElement(SectionCollapseToggle, { collapse }),
        createElement(SectionCollapseBody, { collapse }, createElement("input", { "aria-label": `${id} input` })),
      );
    }),
  );
}

async function mount(element) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  return {
    container,
    rerender: (next) => act(async () => root.render(next)),
    close() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const toggleOf = (container, id) => container.querySelector(`[data-section-collapse="${id}"]`);
const bodyOf = (container, id) => container.querySelector(`[data-section-body="${id}"]`);

test("with nothing stored every section starts expanded, and the control is a labelled button", async () => {
  localStorage.clear();
  const ui = await mount(createElement(Sections, { projectId: "p1" }));
  try {
    for (const id of ["alpha", "beta"]) {
      const button = toggleOf(ui.container, id);
      assert.equal(button.tagName, "BUTTON", "a real button, so Tab reaches it and Enter/Space press it");
      assert.equal(button.type, "button");
      assert.equal(button.disabled, false);
      assert.equal(button.getAttribute("aria-expanded"), "true");
      assert.equal(button.getAttribute("aria-label"), `Collapse Section ${id} section`);
      const body = bodyOf(ui.container, id);
      assert.equal(button.getAttribute("aria-controls"), body.id, "the control points at the body it hides");
      assert.equal(body.hidden, false);
    }
    assert.equal(localStorage.getItem(sectionCollapseStorageKey("p1")), null, "nothing is written until a section is toggled");
  } finally {
    ui.close();
    localStorage.clear();
  }
});

test("toggling collapses to the header and back, keeping typed input and storing the choice", async () => {
  localStorage.clear();
  const ui = await mount(createElement(Sections, { projectId: "p1" }));
  try {
    const input = ui.container.querySelector('[aria-label="alpha input"]');
    input.value = "half-typed note";
    await act(async () => toggleOf(ui.container, "alpha").click());
    assert.equal(bodyOf(ui.container, "alpha").hidden, true);
    assert.equal(toggleOf(ui.container, "alpha").getAttribute("aria-expanded"), "false");
    assert.equal(toggleOf(ui.container, "alpha").getAttribute("aria-label"), "Expand Section alpha section");
    assert.ok(ui.container.querySelector('[data-section="alpha"] h2'), "the header stays");
    assert.equal(bodyOf(ui.container, "beta").hidden, false, "the other section is untouched");
    assert.deepEqual(JSON.parse(localStorage.getItem(sectionCollapseStorageKey("p1"))), { alpha: true });

    await act(async () => toggleOf(ui.container, "alpha").click());
    assert.equal(bodyOf(ui.container, "alpha").hidden, false);
    assert.equal(ui.container.querySelector('[aria-label="alpha input"]'), input, "the body stayed mounted");
    assert.equal(input.value, "half-typed note");
    assert.deepEqual(JSON.parse(localStorage.getItem(sectionCollapseStorageKey("p1"))), { alpha: false });
  } finally {
    ui.close();
    localStorage.clear();
  }
});

test("the choice is remembered after a remount, separately per project and per section", async () => {
  localStorage.clear();
  const first = await mount(createElement(Sections, { projectId: "p1" }));
  await act(async () => toggleOf(first.container, "beta").click());
  first.close();
  try {
    const reloaded = await mount(createElement(Sections, { projectId: "p1" }));
    try {
      assert.equal(bodyOf(reloaded.container, "beta").hidden, true, "p1 beta is still collapsed after the reload");
      assert.equal(bodyOf(reloaded.container, "alpha").hidden, false, "p1 alpha was never collapsed");
    } finally {
      reloaded.close();
    }
    const other = await mount(createElement(Sections, { projectId: "p2" }));
    try {
      assert.equal(bodyOf(other.container, "beta").hidden, false, "another project keeps its own state");
      await act(async () => toggleOf(other.container, "alpha").click());
    } finally {
      other.close();
    }
    assert.equal(readSectionCollapsed("p1", "alpha"), undefined);
    assert.equal(readSectionCollapsed("p1", "beta"), true);
    assert.equal(readSectionCollapsed("p2", "alpha"), true);
    assert.equal(readSectionCollapsed("p2", "beta"), undefined);
  } finally {
    localStorage.clear();
  }
});

test("a section that started collapsed before keeps that default, and expanding it is remembered", async () => {
  localStorage.clear();
  const ui = await mount(createElement(Sections, { projectId: "p1", defaults: { beta: true } }));
  try {
    assert.equal(bodyOf(ui.container, "beta").hidden, true);
    assert.equal(bodyOf(ui.container, "alpha").hidden, false);
    await act(async () => toggleOf(ui.container, "beta").click());
  } finally {
    ui.close();
  }
  const reloaded = await mount(createElement(Sections, { projectId: "p1", defaults: { beta: true } }));
  try {
    assert.equal(bodyOf(reloaded.container, "beta").hidden, false, "the stored expanded choice beats the collapsed default");
  } finally {
    reloaded.close();
    localStorage.clear();
  }
});

test("unreadable stored state falls back to the defaults, and another tab's change is picked up", async () => {
  localStorage.setItem(sectionCollapseStorageKey("p1"), "{not json");
  const ui = await mount(createElement(Sections, { projectId: "p1" }));
  try {
    assert.equal(bodyOf(ui.container, "alpha").hidden, false);
    await act(async () => {
      localStorage.setItem(sectionCollapseStorageKey("p1"), JSON.stringify({ alpha: true, beta: "yes" }));
      window.dispatchEvent(new window.StorageEvent("storage", { key: sectionCollapseStorageKey("p1") }));
    });
    assert.equal(bodyOf(ui.container, "alpha").hidden, true);
    assert.equal(bodyOf(ui.container, "beta").hidden, false, "a non-boolean entry is ignored");
  } finally {
    ui.close();
    localStorage.clear();
  }
});

test("HudPanel without a collapse renders exactly as before; with one it collapses to its header", async () => {
  localStorage.clear();
  const plain = await mount(
    createElement(HudPanel, { icon: createElement("i"), title: "Station", headerRight: createElement("span", null, "chip") },
      createElement("p", { id: "child" }, "body text")),
  );
  try {
    const panel = plain.container.firstElementChild;
    assert.equal(plain.container.querySelector("button"), null, "no control unless the caller opts in");
    assert.equal(plain.container.querySelector("#child").parentElement, panel, "children stay direct children of the panel");
    const header = [...panel.children].find((el) => el.querySelector("h3"));
    assert.equal(header.className, "mb-3 flex flex-wrap items-center gap-3");
  } finally {
    plain.close();
  }

  function Opted() {
    const section = useProjectSectionCollapse("p1");
    return createElement(HudPanel, { icon: createElement("i"), title: "Station", headerRight: createElement("span", null, "chip"), collapse: section("station", "Station") },
      createElement("p", { id: "child" }, "body text"));
  }
  const ui = await mount(createElement(Opted));
  try {
    const header = [...ui.container.firstElementChild.children].find((el) => el.querySelector("h3"));
    assert.ok(header.contains(toggleOf(ui.container, "station")), "the control sits in the header");
    await act(async () => toggleOf(ui.container, "station").click());
    assert.equal(bodyOf(ui.container, "station").hidden, true);
    assert.ok(bodyOf(ui.container, "station").contains(ui.container.querySelector("#child")), "the body is hidden, not removed");
    assert.match(header.textContent, /chip/, "header status stays visible while collapsed");
    assert.doesNotMatch(header.className, /mb-3/, "no gap is left under a collapsed header");
  } finally {
    ui.close();
    localStorage.clear();
  }
});

const intakeProject = {
  id: "project/a", name: "Garden", phase: "intake", path: "", type: "project",
  needs: [{ id: "audience", kind: "information", description: "Who is this for?", status: "open",
    knowledge: { question: "Who is this for?", revision: 1 } }],
  intake: { revision: 3, brief_revision: 1, state: "handed_off", original: { problem: "Make a garden planner", source_ref: "chat:idea", at: "2026-11-01T00:00:00Z" },
    brief: { purpose: "Plan seasonal planting" }, sources: [], need_ids: ["audience"], pending_need_id: null,
    workspace: { state: "unassigned" }, review: null, review_history: [], brief_history: [], operations: [],
    acceptance: { brief_revision: 1, next_step: "Plan the first checkpoint" } },
};

test("Intake collapses to its title and status, keeping the backlog attention signal visible", async () => {
  localStorage.clear();
  function Page() {
    const section = useProjectSectionCollapse(intakeProject.id);
    return createElement(ProjectIntakePanel, { project: intakeProject, onDiscuss: () => {}, onUpdate: () => {}, collapse: section("intake", "Project intake") });
  }
  const ui = await mount(createElement(Page));
  try {
    const button = toggleOf(ui.container, "intake");
    assert.ok(ui.container.querySelector("header").contains(button), "the control is in the Intake header");
    assert.equal(button.getAttribute("aria-label"), "Collapse Project intake section");
    assert.ok([...ui.container.querySelectorAll("button")].some((b) => b.textContent === "Discuss next step"));
    await act(async () => button.click());
    const header = ui.container.querySelector("header");
    assert.match(header.textContent, /Project intake/);
    assert.match(header.textContent, /Accepted for planning/);
    assert.equal(header.querySelector("[data-intake-backlog]").dataset.intakeBacklog, "not-recorded", "the unrecorded-backlog warning stays in the collapsed header");
    assert.equal(bodyOf(ui.container, "intake").hidden, true);
    assert.ok(bodyOf(ui.container, "intake").textContent.includes("Knowledge needs"), "the body is hidden, not removed");
    assert.equal([...ui.container.querySelectorAll("button")].some((b) => b.textContent === "Discuss next step"), false, "body actions fold away with the body");
    await act(async () => toggleOf(ui.container, "intake").click());
    assert.equal(bodyOf(ui.container, "intake").hidden, false);
    assert.ok([...ui.container.querySelectorAll("button")].some((b) => b.textContent === "Discuss next step"));
  } finally {
    ui.close();
    localStorage.clear();
  }
});

test("Notes uses the shared control: a draft note survives collapse, and + Add still expands", async () => {
  localStorage.clear();
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ notes: [] }) });
  function Page() {
    const section = useProjectSectionCollapse("p-notes");
    return createElement(ProjectNotes, { projectId: "p-notes", collapse: section("notes", "Project Notes") });
  }
  const ui = await mount(createElement(Page));
  try {
    assert.equal(ui.container.querySelector('[role="button"]'), null, "the old div toggle is gone");
    await act(async () => ui.container.querySelector('[title="Add Note"]').click());
    const textarea = ui.container.querySelector("textarea");
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(textarea, "Remember the permit");
      textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => toggleOf(ui.container, "notes").click());
    assert.equal(bodyOf(ui.container, "notes").hidden, true);
    assert.equal(readSectionCollapsed("p-notes", "notes"), true);
    await act(async () => ui.container.querySelector('[title="Add Note"]').click());
    assert.equal(bodyOf(ui.container, "notes").hidden, false, "+ expands a collapsed Notes section, as before");
    assert.equal(ui.container.querySelector("textarea").value, "Remember the permit");
  } finally {
    ui.close();
    globalThis.fetch = original;
    localStorage.clear();
  }
});

test("Operations Report fills its row while expanded and shrinks to its header when collapsed", async () => {
  localStorage.clear();
  function Page() {
    const section = useProjectSectionCollapse("p-ops");
    return createElement(ActivityReport, { brief: null, collapse: section("operations-report", "Operations Report") });
  }
  const ui = await mount(createElement(Page));
  try {
    const panel = () => ui.container.querySelector(".hud-scanlines");
    assert.ok(panel().classList.contains("h-full"), "expanded, it keeps the full height that matches the rail beside it");
    await act(async () => toggleOf(ui.container, "operations-report").click());
    assert.equal(panel().classList.contains("h-full"), false, "collapsed, it no longer stretches to the row");
    assert.equal(bodyOf(ui.container, "operations-report").hidden, true);
  } finally {
    ui.close();
    localStorage.clear();
  }
});

test("the task archive keeps its collapsed start, now through the shared mechanism", async () => {
  localStorage.clear();
  const tasks = [{ id: "t1", title: "Shipped thing", status: "completed", createdAt: "2026-11-01T00:00:00Z" }];
  function Page() {
    const section = useProjectSectionCollapse("p-archive");
    return createElement(TaskArchive, { projectId: "p-archive", tasks, onTasksChange: () => {}, onTaskSelect: () => {},
      collapse: section("task-archive", "Archive", { defaultCollapsed: true }) });
  }
  const ui = await mount(createElement(Page));
  try {
    const button = toggleOf(ui.container, "task-archive");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.match(button.textContent, /Archive/, "its visible header text names it");
    assert.equal(bodyOf(ui.container, "task-archive").hidden, true);
    await act(async () => button.click());
    assert.equal(bodyOf(ui.container, "task-archive").hidden, false);
    assert.match(bodyOf(ui.container, "task-archive").textContent, /Shipped thing/);
    assert.equal(readSectionCollapsed("p-archive", "task-archive"), false);
  } finally {
    ui.close();
    localStorage.clear();
  }
});
