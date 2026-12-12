const express = require("express");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");

test("concurrent admissions and retries for one reviewed revision reuse one scoped task", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "skill-release-"));
    const previous = process.env.NEXUS_DB_PATH;
    process.env.NEXUS_DB_PATH = path.join(root, "board.db");
    jest.resetModules();
    const db = require("../../db");
    const sql = new Database(process.env.NEXUS_DB_PATH);
    const app = express();
    app.use(express.json(), require("../routes/tasks")({ db, PROJECT_ROOT: root }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    try {
        const project_id = "11111111-1111-4111-8111-111111111111";
        sql.prepare("INSERT INTO projects (id,name,path) VALUES (?,?,?)").run(project_id,"Praxis",root);
        const revision = "a".repeat(64);
        const title = "Implement reviewed skill revision " + revision;
        const body = { project_id, title, status: "todo", source: "praxis", description: "Implementation",
            metadata: { skillRevision: revision },
            antigravity_payload: { workspace: root, prompt: "Isolated release " + revision, target_files: ["skill-releases/" + revision + ".json"] } };
        const post = (data = body) => fetch(base, { method: "POST", headers: { "Content-Type":"application/json" }, body: JSON.stringify(data) });
        const results = await Promise.all([post(),post()]);
        expect(results.some(r => r.status === 201)).toBe(true);
        const retry = await post();
        expect(retry.status).toBe(200);
        const task = await retry.json();
        expect(task.metadata.skillRevision).toEqual(revision);
        expect((await post({ ...body, title: "different scope" })).status).toBe(409);
        expect((await post({ ...body, metadata: { skillRevision: "invalid" } })).status).toBe(400);
        expect(sql.prepare("SELECT count(*) n FROM tasks").get().n).toBe(1);
        const persisted = await (await fetch(base + "/" + task.id)).json();
        expect(persisted.antigravity_payload.prompt).toEqual(body.antigravity_payload.prompt);
        expect(persisted.title).toEqual(title);
    } finally {
        await new Promise(resolve => server.close(resolve));
        sql.close();
        if (previous === undefined) delete process.env.NEXUS_DB_PATH;
        else process.env.NEXUS_DB_PATH = previous;
        fs.rmSync(root,{recursive:true,force:true});
    }
});
