// Run from the repository root after a dashboard build. PLAYWRIGHT_PATH can point
// to an existing Playwright installation. All API traffic is intercepted.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const net = require("node:net");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");

const replies = ["Keep the walkthrough first.", "Show the shorter demo."];
const reply = "Tuesday at ten works.";
const messages = [
    ["assistant", "The revised agenda is ready.\n\nI moved the project walkthrough ahead of the discussion so everyone can see the changes first."],
    ["user", "What else needs a decision?"],
    ["assistant", "There are two options for the demo.\n\nWe can show the full workflow or focus on the part the team will use first."],
    ["assistant", "What time should I put on the invitation?"],
].map(([role, content], index) => ({
    role, content, id: `agenda-${index}`, conversation_id: "agenda", created_at: `2026-12-06T15:0${index}:00Z`,
}));

async function check(browser, origin, device, width, height) {
    const phone = device === "phone";
    const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, serviceWorkers: "block" });
    const posts = [];
    try {
        await context.routeWebSocket("**/*", () => {});
        await context.route("**/*", async route => {
            const url = new URL(route.request().url());
            if (url.pathname === "/api/ai/chat" && route.request().method() === "POST") {
                posts.push(route.request().postDataJSON());
                if (posts.length === 1) return route.fulfill({ status: 503, json: { error: "Test relay unavailable" } });
                return route.fulfill({ json: { response: "Received the agenda notes.", assistantMessageId: "confirmed" } });
            }
            if (url.pathname === "/api/chat/active") return route.fulfill({ json: { conversation: { id: "agenda" }, messages, hasMore: false } });
            if (["/api/projects", "/api/pins"].includes(url.pathname)) return route.fulfill({ json: [] });
            if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/socket.io")) return route.fulfill({ status: 404, json: {} });
            return url.origin === origin ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        const chat = page.locator("#station-core");
        const assistants = chat.locator('[data-message-row="assistant"]');
        const draftInputs = chat.getByRole("textbox", { name: "Reply note" });
        const composer = chat.getByRole("textbox", { name: "Message Praxis" });
        const press = button => phone ? button.tap() : button.click();
        async function openChat() {
            await page.goto(origin, { waitUntil: "domcontentloaded" });
            await press(chat.getByRole("button", { name: "Maximize viewscreen" }));
            await assistants.first().waitFor();
        }

        await openChat();
        assert.equal(await chat.getByRole("button", { name: "Add note" }).count(), 2);
        for (const index of [1, 0]) {
            await press(assistants.nth(index).getByRole("button", { name: "Add note" }));
            await assistants.nth(index).getByRole("textbox", { name: "Reply note" }).fill(replies[index]);
        }
        await composer.fill(reply);
        await page.goto(origin + "/operator-sign-in", { waitUntil: "domcontentloaded" });
        await openChat();
        assert.deepEqual(await draftInputs.evaluateAll(nodes => nodes.map(input => input.value)), replies);
        const sendNotes = chat.getByRole("button", { name: /Send notes.*2/ });
        await sendNotes.waitFor();
        await assistants.first().scrollIntoViewIfNeeded();
        const box = await sendNotes.boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= height);
        await page.screenshot({ path: path.join(__dirname, device + ".png") });
        assert.equal(posts.length, 0);

        const send = phone ? sendNotes : chat.getByRole("button", { name: "Send message", exact: true });
        await press(send);
        await chat.getByText(/Reply could not be confirmed: Server returned Test relay unavailable/).waitFor();
        assert.equal(await draftInputs.count(), 2);
        assert.equal(await composer.inputValue(), reply);
        await press(send);
        await chat.getByText("Received the agenda notes.", { exact: true }).waitFor();
        assert.equal(posts.length, 2);
        assert.equal(posts[0].clientMessageId, posts[1].clientMessageId);
        assert.equal(posts[0].message, posts[1].message);
        const parts = posts[0].message;
        assert.ok(parts.includes(replies[0]) && parts.indexOf(replies[0]) < parts.indexOf(replies[1]));
        assert.equal(parts.includes(reply), !phone);
        assert.equal(await sendNotes.count(), 0);
        assert.equal(await composer.inputValue(), phone ? reply : "");
        assert.equal(await chat.locator('[data-message-row="user"]').filter({ hasText: replies[0] }).count(), 1);
        console.log(`${device} ${width}x${height}: drafts restored after sign-in navigation; failed send kept both; retry used the same ID and text; one operator row; accepted notes cleared`);
    } finally { await context.close(); }
}

async function main() {
    const socket = net.createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const { port } = socket.address();
    await new Promise(resolve => socket.close(resolve));
    const next = spawn("./node_modules/.bin/next", ["start", "-p", String(port), "-H", "127.0.0.1"], {
        cwd: "dashboard", env: { ...process.env, NEXT_PUBLIC_API_URL: "http://127.0.0.1:1" }, stdio: ["ignore", "pipe", "inherit"],
    });
    const exited = once(next, "exit");
    let browser;
    try {
        const ready = new Promise(resolve => next.stdout.on("data", data => { if (data.toString().includes("Ready")) resolve(); }));
        await Promise.race([ready, exited.then(() => { throw Error("Dashboard exited before startup"); })]);
        browser = await chromium.launch({ channel: "chrome" });
        const origin = "http://127.0.0.1:" + port;
        await check(browser, origin, "desktop", 1280, 800);
        await check(browser, origin, "phone", 390, 844);
    } finally {
        await browser?.close();
        next.kill();
        await exited;
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
