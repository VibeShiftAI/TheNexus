import { getAuthHeader } from "@/lib/auth";
import { ensureLocalOperatorSession, localOperatorHeaders } from "@/lib/local-operator-session";

// Preserve the terminal's single retry after a proxy connection reset, including
// its two-second reconnect delay. Reuse the serialized body and its turn ID.
const RECONNECT_DELAY_MS = 2000;

export async function postChatTurn(body: string, stream: boolean): Promise<Response> {
    const auth = await getAuthHeader();
    async function post() {
        await ensureLocalOperatorSession();
        const local = localOperatorHeaders("/api/ai/chat");
        return fetch(`/api/ai/chat?_cb=${Date.now()}`, {
            method: "POST",
            credentials: "include",
            ...(Object.keys(local).length ? { redirect: "error" as const } : {}),
            headers: { ...(stream ? { Accept: "text/event-stream" } : {}), ...auth, ...local },
            body,
        });
    }

    try {
        return await post();
    } catch (error) {
        if (!(error instanceof Error) || (error.name !== "TypeError" && !/fetch|network/i.test(error.message))) throw error;
        console.warn("[Praxis Terminal] Connection reset. Retrying the same turn in two seconds.");
        await new Promise(resolve => setTimeout(resolve, RECONNECT_DELAY_MS));
        return post();
    }
}
