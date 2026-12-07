import { isTurnStep, type TurnStep } from './chat-turn-steps';

export interface PraxisTurnStatus {
    type: 'status';
    state: string;
    message: string;
    turn_id?: string;
    active_turn_id?: string | null;
    status_url?: string;
    /** Time since the turn started, measured by Praxis. */
    elapsed_ms?: number;
    /** The conversation the server saved this turn in. */
    conversation_id?: string;
}

export type PraxisTurnStep = TurnStep & { type: 'step'; turn_id?: string; elapsed_ms?: number };

/** Decode the chat relay stream; progress and partial text never confirm completion. */
export async function readPraxisEventStream(
    response: Response,
    onDelta: (delta: string) => void,
    onStatus?: (status: PraxisTurnStatus) => void,
    onStep?: (step: PraxisTurnStep) => void,
): Promise<any> {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Streaming response did not include a readable body');

    const decoder = new TextDecoder();
    let buffer = '';
    let finalEvent: any = null;

    const handleFrame = (frame: string) => {
        const data = frame
            .split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart())
            .join('\n');
        if (!data || data === '[DONE]') return;

        const event = JSON.parse(data);
        if (event.type === 'error') throw new Error(event.error || 'Praxis response interrupted');
        if (event.type === 'status' && typeof event.message === 'string') {
            onStatus?.(event);
        } else if (event.type === 'step') {
            if (isTurnStep(event)) onStep?.(event as PraxisTurnStep);
        } else if (event.type === 'delta' && typeof event.delta === 'string') {
            onDelta(event.delta);
        } else if (event.type === 'final') {
            finalEvent = event;
        }
    };

    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() || '';
        for (const frame of frames) {
            handleFrame(frame);
            if (finalEvent) {
                // Closing is best-effort and must not delay or discard the completed reply.
                try { void reader.cancel().catch(() => {}); } catch { /* Already disconnected. */ }
                reader.releaseLock();
                return finalEvent;
            }
        }
    }

    buffer += decoder.decode();
    if (buffer.trim()) handleFrame(buffer);
    if (!finalEvent) throw new Error('Praxis response ended before completion was confirmed');
    return finalEvent;
}
