import assert from "node:assert/strict";
import test from "node:test";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { usePathname } from "next/navigation";
import { setPathname } from "../../../test/stubs/next-navigation.mjs";
import { ProjectComms } from "../project-comms.tsx";
import { MailDrafts } from "../mail-drafts.tsx";

const project = { id: "garden", name: "Garden Studio" };
const report = { id: "sr_calendar", project_id: project.id, trigger: "manual", status: "review",
    generated_at: "2026-11-29T10:00:00.000Z", items: [], questions: [], feedback: [] };
const draft = {
    id: "mail-calendar", source: { kind: "report", id: report.id }, project: project.name,
    version: "v1", status: "draft", subject: "Calendar", body: "Class calendar.", to: "reader@example.com",
    cc: ["operator@example.com"], createdAt: report.generated_at, updatedAt: report.generated_at,
    withheld: [{ kind: "item", ref: "stage-1", task_id: "stage-1", title: "Staff notes",
        reason: "internal", detail: "Marked internal by the writer." }],
};

function Screen() {
    const path = usePathname();
    if (path.startsWith("/mail?")) {
        window.history.replaceState({}, "", path);
        return createElement(MailDrafts, { folder: "drafts", onCounts() {} });
    }
    return createElement(ProjectComms, { project, onUpdate() {} });
}

test("Send in Report history opens the matching Mail draft with its withheld reasons before delivery", async () => {
    const saved = globalThis.fetch;
    const post = [];
    globalThis.fetch = async (url, opts) => {
        const { pathname } = new URL(String(url), "http://localhost");
        if (opts?.method === "POST") post.push(pathname);
        const data = pathname.endsWith("/send") ? { ok: true, report } :
            pathname.endsWith("/stakeholder-reports") ? { reports: [report] } :
            pathname.includes("/drafts-review") ? { items: [draft], counts: { drafts: 1, cancelled: 0 } } :
            { items: [], counts: { drafts: 0, cancelled: 0 }, contacts: [], events: [] };
        return { ok: true, json: async () => data };
    };
    setPathname("/projects/garden");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(createElement(Screen)));
        const buttons = () => [...host.querySelectorAll("button")];
        await act(async () => buttons().find(b => b.textContent.includes("Report history")).click());
        await act(async () => buttons().find(b => b.textContent === "Send").click());
        assert.equal(window.location.search, "?draft=sr_calendar");
        const list = host.querySelector('[aria-label="Kept out of the client copy"]');
        assert.equal(list.querySelector("[data-withheld]").dataset.withheld, "internal");
        assert.match(list.textContent, /Staff notes.*Marked internal by the writer/);
        assert.equal(host.querySelector('[aria-label="Message body"]').value, draft.body);
        assert.deepEqual(post, ["/api/praxis/stakeholder-reports/sr_calendar/send"]);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        setPathname("/");
        window.history.replaceState({}, "", "/");
        globalThis.fetch = saved;
    }
});
