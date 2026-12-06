import test from "node:test";
import assert from "node:assert/strict";
import { act, cortexTestStore, mountTerminal, typeCharacter } from "./helpers.mjs";

const conversation = "test-conversation";
const rows = ["First opening\nOther details", "Second opening", "Latest opening", "Operator reply", "System update"]
    .map((content, i) => ({ id: `row-${i}`, role: ["assistant", "assistant", "assistant", "user", "system"][i], content,
        timestamp: new Date("2026-12-06T09:00:00Z") }));
const buttons = (container, label) => [...container.querySelectorAll("button")].filter(button => button.textContent.trim().startsWith(label));
const editors = container => [...container.querySelectorAll('textarea[aria-label="Reply note"]')];
function addNote(container, index, text) {
    const row = container.querySelectorAll('[data-message-row="assistant"]')[index];
    act(() => buttons(row, "Add note")[0].click());
    typeCharacter(row.querySelector("textarea"), text);
}

test("notes stay in their conversation, survive remount and follow new replies", () => {
    window.sessionStorage.clear();
    let view = mountTerminal(rows);
    try {
        let root = view.container;
        assert.equal(buttons(root, "Add note").length, 2);
        addNote(root, 0, "Keep this");
        addNote(root, 1, "Remove this");
        act(() => buttons(root, "Remove note")[1].click());
        act(() => cortexTestStore.setConversation("other", rows));
        assert.equal(buttons(root, "Send notes").length, 0);
        act(() => cortexTestStore.setConversation(conversation, rows));
        assert.equal(editors(root)[0].value, "Keep this");
        view.unmount();
        view = mountTerminal(rows);
        root = view.container;
        assert.equal(editors(root)[0].value, "Keep this");
        act(() => cortexTestStore.update(previous => [...previous, { ...rows[2], id: "newest" }]));
        assert.equal(buttons(root, "Add note").length, 2);
        assert.equal(editors(root)[0].value, "Keep this");
    } finally { view.unmount(); }
});

for (const withComposer of [false, true]) {
    test(`one ordered message via ${withComposer ? "composer" : "Send notes"}, retry keeps identity and in-flight edits survive`, async () => {
        window.sessionStorage.clear();
        const { container, unmount } = mountTerminal(rows);
        const conversation = withComposer ? "composer-conversation" : "manual-conversation";
        act(() => cortexTestStore.setConversation(conversation, rows));
        const original = globalThis.fetch;
        const posts = [];
        let respond;
        globalThis.fetch = async (url, init) => {
            if (init?.method !== "POST" || !String(url).includes("/api/ai/chat")) return Response.json({});
            posts.push(JSON.parse(init.body));
            return new Promise(resolve => { respond = resolve; });
        };
        try {
            addNote(container, 1, "Second answer");
            addNote(container, 0, "First answer");
            const composer = container.querySelector('[aria-label="Message Praxis"]');
            typeCharacter(composer, "Latest answer");
            const send = () => withComposer ? container.querySelector('[aria-label="Send message"]') : buttons(container, "Send notes")[0];
            assert.match(buttons(container, "Send notes")[0].textContent, /2/);
            assert.equal(posts.length, 0);
            await act(async () => { send().click(); send().click(); });
            assert.equal(posts.length, 1);
            assert.match(posts[0].message, /First opening[\s\S]*First answer[\s\S]*Second opening[\s\S]*Second answer/);
            for (const i of [0,1]) assert.ok(posts[0].message.includes(`nexus://conversation/${conversation}/message/row-${i}`));
            assert.ok(posts[0].message.includes(rows[0].timestamp.toISOString()));
            assert.equal(posts[0].message.includes("Latest answer"), withComposer);
            await act(async () => respond(Response.json({ error: "Unavailable", response: "Could not reach Praxis" }, { status: 503 })));
            assert.equal(editors(container).length, 2);
            assert.equal(buttons(container, "Add note").length, 0, "a relay error cannot displace the latest Praxis message");
            assert.equal(composer.value, "Latest answer");
            await act(async () => send().click());
            assert.equal(posts.length, 2);
            assert.equal(posts[0].clientMessageId, posts[1].clientMessageId);
            typeCharacter(editors(container)[1], " amended");
            await act(async () => respond(Response.json({ response: "Got it", assistantMessageId: "saved" })));
            assert.deepEqual(editors(container).map(input => input.value), ["Second answer amended"]);
            assert.equal(composer.value, withComposer ? "" : "Latest answer");
        } finally { unmount(); globalThis.fetch = original; }
    });
}

test("a fresh store retries offscreen notes with their original turn ID and composer reply", async () => {
    const { createReplyNoteStore, formatReplyNotes } = await import("../src/lib/chat-reply-notes.ts");
    const id = "reload/retry";
    const store = createReplyNoteStore(id);
    store.edit(rows[0], "Earlier response", rows);
    const before = store.begin("Original reply");
    assert.ok(before);
    assert.equal(store.begin("Double tap"), null);
    const reloaded = createReplyNoteStore(id);
    // Opening and dismissing an empty editor must not mint a different turn ID.
    reloaded.edit(rows[1], "", rows.slice(1));
    const after = reloaded.begin("");
    assert.deepEqual(after, before);
    assert.equal(formatReplyNotes(id, after), formatReplyNotes(id, before));
    assert.ok(formatReplyNotes(id, after).includes("nexus://conversation/reload%2Fretry/message/row-0"));
    reloaded.finish(after, true);
    assert.equal(createReplyNoteStore(id).get(), null);
});

test("an unconfirmed turn keeps its exact payload across edits and a closed tab", async () => {
    const { createReplyNoteStore } = await import("../src/lib/chat-reply-notes.ts");
    const id = "closed-tab";
    const store = createReplyNoteStore(id);
    store.edit(rows[0], "Keep original", rows);
    store.edit(rows[1], "Before correction", rows);
    const first = store.begin("Original reply");
    store.edit(rows[1], "Corrected", rows);
    store.finish(first, false);
    store.edit(rows[2], "Also send this", rows);
    window.sessionStorage.clear();

    const reopened = createReplyNoteStore(id);
    assert.deepEqual(reopened.get()?.notes.map(n => n.text), ["Keep original", "Corrected", "Also send this"]);
    assert.equal(createReplyNoteStore(id + "-other").get(), null);
    const retry = reopened.begin("Different reply");
    assert.deepEqual(retry, first);
    reopened.finish(retry, true);
    const next = reopened.begin("Different reply");
    assert.notEqual(next.id, first.id);
    assert.deepEqual(next.notes.map(n => n.text), ["Corrected", "Also send this"]);
    assert.equal(next.reply, "Different reply");
    reopened.finish(next, true);
    assert.equal(createReplyNoteStore(id).get(), null);
});

test("retry before history catches up delivers only the new revisions and new composer text", async t => {
    const { container, unmount } = mountTerminal(rows);
    t.after(unmount);
    act(() => cortexTestStore.setConversation("retry-without-history", rows));
    const deliveries = new Map();
    const attempts = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        if (init?.method !== "POST") return Response.json({});
        const { clientMessageId, message } = JSON.parse(init.body);
        attempts.push({ clientMessageId, message });
        if (!deliveries.has(clientMessageId)) deliveries.set(clientMessageId, message);
        if (attempts.length === 1) return new Response(null, { status: 502 });
        return Response.json({ response: "Saved", assistantMessageId: clientMessageId + ":reply" });
    });
    addNote(container, 0, "Already delivered");
    await act(async () => buttons(container, "Send notes")[0].click());
    addNote(container, 1, "Fresh note");
    const composer = container.querySelector('[aria-label="Message Praxis"]');
    typeCharacter(composer, "New reply");
    await act(async () => container.querySelector('[aria-label="Send message"]').click());
    assert.deepEqual(attempts[1], attempts[0], "an unknown outcome is resolved with the original exact turn");
    const delivered = [...deliveries.values()];
    assert.equal(delivered.length, 2);
    assert.match(delivered[0], /Already delivered/);
    assert.doesNotMatch(delivered[1], /Already delivered/);
    assert.match(delivered[1], /Fresh note[\s\S]*New reply/);
    assert.equal(composer.value, "");
    assert.equal(editors(container).length, 0);
});

test("only a successful reply linked to the submitted turn confirms the notes and their composer", async () => {
    const { conversationNotes, reconcileReplyNotes } = await import("../src/lib/chat-reply-notes.ts");
    const { bindNoteReply, writeChatDraft } = await import("../src/lib/chat-draft.ts");
    const id = "exact-receipt";
    const { container, unmount } = mountTerminal(rows);
    try {
        act(() => cortexTestStore.setConversation(id, rows));
        addNote(container, 0, "Must keep");
        const composer = container.querySelector('[aria-label="Message Praxis"]');
        typeCharacter(composer, "Bundled reply");
        const store = conversationNotes(id);
        let submitted;
        act(() => {
            submitted = store.begin(composer.value);
            bindNoteReply(submitted.id, composer.value);
            store.finish(submitted, false);
        });
        const receipt = { ...rows[0], conversation_id: id, id: submitted.id + ":reply", metadata: { replyTo: submitted.id } };
        for (const message of [
            { ...receipt, id: submitted.id, role: "user" },
            { ...receipt, conversation_id: "another-conversation" },
            { ...receipt, metadata: { replyTo: "other-turn" } },
            { ...receipt, metadata: { ...receipt.metadata, state: "uncertain" } },
        ]) {
            act(() => reconcileReplyNotes(message));
            assert.equal(store.get().pending.id, submitted.id);
            assert.equal(composer.value, "Bundled reply");
        }
        act(() => reconcileReplyNotes(receipt));
        assert.equal(store.get(), null);
        assert.equal(composer.value, "");
    } finally { unmount(); writeChatDraft(""); }
});

test("previously saved session drafts migrate with their original retry identity", async () => {
    const { createReplyNoteStore } = await import("../src/lib/chat-reply-notes.ts");
    const key = "nexus:chat-reply-notes:legacy";
    const original = { id: "old-turn", reply: "Old reply", notes: [
        { messageId: rows[0].id, timestamp: rows[0].timestamp.toISOString(), opening: "Opening", text: "Old note", revision: "old-revision" },
    ] };
    window.sessionStorage.setItem(key, JSON.stringify(original));
    assert.deepEqual(createReplyNoteStore("legacy").get().notes, original.notes);
    window.sessionStorage.clear();
    const store = createReplyNoteStore("legacy");
    assert.deepEqual(store.begin(""), original);
    store.finish(original, true);
    assert.equal(createReplyNoteStore("legacy").get(), null);
});

test("after an explicit rejection, editing and resending delivers the current notes", async t => {
    const { container, unmount } = mountTerminal(rows);
    t.after(unmount);
    act(() => cortexTestStore.setConversation("rejected-before-work", rows));
    const posts = [];
    t.mock.method(globalThis, "fetch", async (_url, init) => {
        if (init?.method !== "POST") return Response.json({});
        const post = JSON.parse(init.body);
        posts.push(post);
        return Response.json(post.clientMessageId === posts[0].clientMessageId
            ? { state: "rejected", error: "request_rejected", response: "Rejected before work began" }
            : { response: "Accepted", assistantMessageId: post.clientMessageId + ":reply" });
    });
    addNote(container, 0, "Keep after rejection");
    addNote(container, 1, "Fix this");
    const send = () => act(async () => buttons(container, "Send notes")[0].click());
    await send();
    assert.equal(editors(container).length, 2);
    await send();
    assert.equal(posts[1].clientMessageId, posts[0].clientMessageId);
    typeCharacter(editors(container)[1], " now corrected");
    await send();
    assert.notEqual(posts[2].clientMessageId, posts[0].clientMessageId);
    assert.match(posts[2].message, /Keep after rejection[\s\S]*Fix this now corrected/);
    assert.equal(editors(container).length, 0);
});
