jest.mock('../services/praxis-client', () => ({ ...jest.requireActual('../services/praxis-client'), praxisFetch: jest.fn(async () => ({ ok: true })) }));
const express = require('express');
const http = require('http');

function listen(app) {
    const server = http.createServer(app);
    const sockets = new Set();
    server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ server, sockets, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

function close(handle) {
    for (const socket of handle.sockets) socket.destroy();
    return new Promise((resolve) => handle.server.close(resolve));
}

async function requestJson(url, options = {}) {
    const res = await fetch(url, options);
    return {
        status: res.status,
        body: await res.json(),
    };
}

describe('model control route', () => {
    // Tests that need the CLIs' model lists install a registry fixture here.
    let registryCleanup = null;
    const useRegistry = () => { registryCleanup = require('./fixtures/model-registry').useModelRegistryFixture(); };
    afterEach(() => { if (registryCleanup) registryCleanup(); registryCleanup = null; });
    let handle;

    afterEach(async () => {
        if (handle) await close(handle);
        handle = null;
    });

    test('returns model-control options and updates local-only mode', async () => {
        const db = {
            getModels: jest.fn(async () => [{ id: 'local-llama', provider: 'local', api_model_id: 'llama3.2' }]),
            getModel: jest.fn(async () => ({ id: 'local-llama', provider: 'local', api_model_id: 'llama3.2', is_active: true })),
            getModelAliases: jest.fn(async () => [{ alias: 'local_default', target: 'model:local-llama' }]),
            getProjectModelAliases: jest.fn(async () => [{ alias: 'coder', target: 'model:local-llama' }]),
            getModelControlSetting: jest.fn(async () => ({ enabled: false, reason: null })),
            getProjectModelControlSetting: jest.fn(async () => ({
                enabled: true,
                requiredCapabilities: ['coding'],
                fallbackChain: ['alias:local_default']
            })),
            setModelControlSetting: jest.fn(async (_key, value) => value),
            setProjectModelControlSetting: jest.fn(async (_projectId, _key, value) => value),
            upsertModelAlias: jest.fn(async (record) => record),
            upsertProjectModelAlias: jest.fn(async (projectId, record) => ({ project_id: projectId, ...record })),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        await expect(requestJson(`${handle.baseUrl}/api/model-control/options?projectId=project-1`))
            .resolves.toEqual({
                status: 200,
                body: {
                    models: [{ id: 'local-llama', provider: 'local', api_model_id: 'llama3.2', apiModelId: 'llama3.2' }],
                    aliases: [{ alias: 'local_default', target: 'model:local-llama' }],
                    projectAliases: [{ alias: 'coder', target: 'model:local-llama' }],
                    thinkingLevels: { 'claude-fable-5-1': 'low', 'claude-opus-5-5': 'xhigh', 'claude-opus-5': 'xhigh' },
                    agentBackend: { backend: 'codex', fallbacks: ['claude-code', 'gemini'] },
                    chatBackend: 'claude-code',
                    chatConfig: {
                        backend: 'claude-code', claudeModel: '', codexModel: '', thinkingLevel: 'default',
                        // Tiers for the effective model (the Opus 5 default).
                        thinkingTiers: ['default', 'low', 'medium', 'high', 'xhigh', 'max']
                    },
                    claudeDefault: 'claude-opus-5-5',
                    codexDefault: '',
                    antigravityDefault: '',
                    codexModels: expect.any(Array),
                    // Without a registry only each CLI's own default is offered.
                    cliAssignments: [
                        { value: 'cli:claude-code', label: 'Claude Code (CLI default)', backend: 'claude-code', efforts: [] },
                        { value: 'cli:codex', label: 'Codex (CLI default)', backend: 'codex', efforts: [] },
                        { value: 'cli:antigravity', label: 'Antigravity (CLI default)', backend: 'antigravity', efforts: [] },
                    ],
                    localOnly: { enabled: false, reason: null },
                    policy: { enabled: false, reason: null },
                    projectPolicy: {
                        enabled: true,
                        requiredCapabilities: ['coding'],
                        fallbackChain: ['alias:local_default']
                    },
                    // Key-aware routing rides the options payload. Its contents
                    // are derived from live dispatch history (asserted in
                    // provider-credential-routing.test.js); here we only pin
                    // that every dispatch surface receives it.
                    credentials: expect.objectContaining({
                        executors: expect.any(Array),
                        providers: expect.any(Array)
                    })
                }
            });

        await expect(requestJson(`${handle.baseUrl}/api/model-control/local-only`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true, reason: 'offline' })
        })).resolves.toEqual({
            status: 200,
            body: { enabled: true, reason: 'offline' }
        });

        await expect(requestJson(`${handle.baseUrl}/api/model-control/policy`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                enabled: true,
                requiredCapabilities: ['coding'],
                fallbackChain: ['alias:local_default'],
                budget: {
                    dailyTokenLimit: 1000,
                    dailyCostLimit: 1.25,
                    autoLocalOnly: false,
                    providerLimits: {
                        anthropic: { dailyTokenLimit: 250, dailyCostLimit: 0.75 }
                    }
                }
            })
        })).resolves.toEqual({
            status: 200,
            body: {
                enabled: true,
                requiredCapabilities: ['coding'],
                fallbackChain: ['alias:local_default'],
                budget: {
                    dailyTokenLimit: 1000,
                    dailyCostLimit: 1.25,
                    autoLocalOnly: false,
                    providerLimits: {
                        anthropic: { dailyTokenLimit: 250, dailyCostLimit: 0.75 }
                    }
                }
            }
        });

        await expect(requestJson(`${handle.baseUrl}/api/model-control/projects/project-1/policy`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                enabled: true,
                requiredCapabilities: ['reasoning'],
                fallbackChain: ['family_latest:google/gemini-pro'],
                budget: { dailyTokenLimit: 500, dailyCostLimit: 0.5, autoLocalOnly: false, providerLimits: {} }
            })
        })).resolves.toEqual({
            status: 200,
            body: {
                enabled: true,
                requiredCapabilities: ['reasoning'],
                fallbackChain: ['family_latest:google/gemini-pro'],
                budget: { dailyTokenLimit: 500, dailyCostLimit: 0.5, autoLocalOnly: false, providerLimits: {} }
            }
        });
    });

    test('reads and updates the codex / antigravity default models', async () => {
        const settings = {};
        const db = {
            getModelControlSetting: jest.fn(async (key) => settings[key] ?? null),
            setModelControlSetting: jest.fn(async (key, value) => { settings[key] = value; return value; }),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        // Unset → empty string means "the CLI's own default".
        await expect(requestJson(`${handle.baseUrl}/api/model-control/codex-default`))
            .resolves.toEqual({ status: 200, body: { model: '' } });

        await expect(requestJson(`${handle.baseUrl}/api/model-control/codex-default`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gpt-5.5' })
        })).resolves.toEqual({ status: 200, body: { model: 'gpt-5.5' } });
        await expect(requestJson(`${handle.baseUrl}/api/model-control/codex-default`))
            .resolves.toEqual({ status: 200, body: { model: 'gpt-5.5' } });

        // Antigravity values are `agy models` display names.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/antigravity-default`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'Gemini 3.1 Pro (High)' })
        })).resolves.toEqual({ status: 200, body: { model: 'Gemini 3.1 Pro (High)' } });

        // Empty clears back to the CLI default; non-strings are rejected.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/antigravity-default`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: '' })
        })).resolves.toEqual({ status: 200, body: { model: '' } });
        const bad = await requestJson(`${handle.baseUrl}/api/model-control/codex-default`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 42 })
        });
        expect(bad.status).toBe(400);
    });

    test('reads and updates per-model thinking levels', async () => {
        const settings = {};
        const db = {
            getModelControlSetting: jest.fn(async (key) => settings[key] ?? null),
            setModelControlSetting: jest.fn(async (key, value) => { settings[key] = value; return value; }),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        // Seeded: Robert's two explicit picks are live before anything is stored.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/thinking-levels`))
            .resolves.toEqual({
                status: 200,
                body: { levels: { 'claude-fable-5-1': 'low', 'claude-opus-5-5': 'xhigh', 'claude-opus-5': 'xhigh' } }
            });

        // Single-model PUT.
        const set = await requestJson(`${handle.baseUrl}/api/model-control/thinking-levels`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gpt-5.6-sol', level: 'high' })
        });
        expect(set.status).toBe(200);
        expect(set.body.levels['gpt-5.6-sol']).toBe('high');
        expect(set.body.levels['claude-opus-5']).toBe('xhigh');

        // An explicit empty level CLEARS a seeded default.
        const cleared = await requestJson(`${handle.baseUrl}/api/model-control/thinking-levels`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'claude-fable-5-1', level: '' })
        });
        expect(cleared.status).toBe(200);
        expect(cleared.body.levels['claude-fable-5-1']).toBeUndefined();

        // Whole-map PUT.
        const bulk = await requestJson(`${handle.baseUrl}/api/model-control/thinking-levels`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ levels: { 'claude-opus-5': 'max', 'claude-fable-5-1': 'low' } })
        });
        expect(bulk.status).toBe(200);
        expect(bulk.body.levels).toEqual({
            'claude-opus-5': 'max',
            'claude-opus-5-5': 'xhigh',
            'claude-fable-5-1': 'low',
            'gpt-5.6-sol': 'high',
        });

        // Validation: unknown level, and a level this model's backend rejects
        // (gpt-5.5 stops at xhigh — "max" would 400 the turn).
        const badLevel = await requestJson(`${handle.baseUrl}/api/model-control/thinking-levels`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'claude-opus-5', level: 'colossal' })
        });
        expect(badLevel.status).toBe(400);
        const tooHigh = await requestJson(`${handle.baseUrl}/api/model-control/thinking-levels`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gpt-5.5', level: 'max' })
        });
        expect(tooHigh.status).toBe(400);
        const noModel = await requestJson(`${handle.baseUrl}/api/model-control/thinking-levels`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ level: 'high' })
        });
        expect(noModel.status).toBe(400);
    });

    test('reads and updates the Praxis chat backend', async () => {
        const settings = {};
        const db = {
            getModelControlSetting: jest.fn(async (key) => settings[key] ?? null),
            setModelControlSetting: jest.fn(async (key, value) => { settings[key] = value; return value; }),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        // Unset → the permanent Claude session is the default.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-backend`))
            .resolves.toEqual({ status: 200, body: { backend: 'claude-code' } });

        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-backend`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backend: 'codex' })
        })).resolves.toEqual({ status: 200, body: { backend: 'codex' } });
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-backend`))
            .resolves.toEqual({ status: 200, body: { backend: 'codex' } });

        // "off" = legacy routed-LLM loop; anything else is rejected.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-backend`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backend: 'off' })
        })).resolves.toEqual({ status: 200, body: { backend: 'off' } });
        const bad = await requestJson(`${handle.baseUrl}/api/model-control/chat-backend`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backend: 'gemini' })
        });
        expect(bad.status).toBe(400);
    });

    test('round-trips signed-in Antigravity selections and preserves the previous chat model', async () => {
        useRegistry();
        const settings = { chat_codex_model: { model: 'gpt-5.5' }, chat_thinking_level: { level: 'low' } };
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', require('../routes/model-control')({ db: {
            getModelControlSetting: async key => settings[key],
            setModelControlSetting: async (key, value) => { settings[key] = value; },
        } }));
        handle = await listen(app);
        const check = async (route, body) => {
            const url = handle.baseUrl + '/api/model-control/' + route;
            const put = await requestJson(url, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            expect(put).toMatchObject({ status: 200, body });
            expect(await requestJson(url)).toEqual(put);
        };
        await check('chat-config', { backend: 'antigravity', antigravityModel: 'Gemini 4 Argon (High)' });
        const selected = await requestJson(handle.baseUrl + '/api/model-control/chat-config');
        expect(selected.body.thinkingLevel).toBe('default');
        expect(selected.body.thinkingTiers).toEqual(['default']);
        await check('agent-backend', { backend: 'antigravity', fallbacks: [] });
        await check('chat-backend', { backend: 'codex' });
        expect((await requestJson(handle.baseUrl + '/api/model-control/chat-config')).body)
            .toMatchObject({ codexModel: 'gpt-5.5', thinkingLevel: 'low' });
    });

    test('keeps the Antigravity CLI and the hosted Gemini API apart as agent backends', async () => {
        // "antigravity" runs the agy CLI; "gemini" is Praxis's in-process Gemini API loop.
        const settings = {};
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', require('../routes/model-control')({ db: {
            getModelControlSetting: async key => settings[key],
            setModelControlSetting: async (key, value) => { settings[key] = value; },
        } }));
        handle = await listen(app);
        const url = handle.baseUrl + '/api/model-control/agent-backend';
        const save = async (body) => {
            const put = await requestJson(url, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            expect(put).toEqual({ status: 200, body });
            expect(await requestJson(url)).toEqual(put);
            expect(settings.agent_backend).toEqual(body);
        };
        await save({ backend: 'antigravity', fallbacks: [] });
        await save({ backend: 'gemini', fallbacks: ['antigravity', 'codex'] });
        await save({ backend: 'antigravity', fallbacks: ['gemini'] });
        await save({ backend: 'codex', fallbacks: ['antigravity', 'claude-code', 'gemini'] });
        // Neither name stands in for the other, and a name of neither is refused.
        const google = await requestJson(url, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend: 'google' }),
        });
        expect(google.status).toBe(400);
        expect(settings.agent_backend).toEqual({ backend: 'codex', fallbacks: ['antigravity', 'claude-code', 'gemini'] });
    });

    test('reads and updates the chat config (backend + models + thinking level)', async () => {
        useRegistry();
        const settings = {};
        const db = {
            getModelControlSetting: jest.fn(async (key) => settings[key] ?? null),
            setModelControlSetting: jest.fn(async (key, value) => { settings[key] = value; return value; }),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        // Unset → all defaults. Tiers are computed against the EFFECTIVE model
        // (empty override → the claude default, Opus 4.8), which supports the
        // extended reasoning set.
        const OPUS_TIERS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`))
            .resolves.toEqual({
                status: 200,
                body: {
                    backend: 'claude-code', claudeModel: '', codexModel: '',
                    thinkingLevel: 'default', thinkingTiers: OPUS_TIERS
                }
            });

        // Partial update: model + thinking level only — backend untouched.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ claudeModel: ' claude-fable-5 ', thinkingLevel: 'high' })
        })).resolves.toEqual({
            status: 200,
            body: {
                backend: 'claude-code', claudeModel: 'claude-fable-5', codexModel: '',
                thinkingLevel: 'high', thinkingTiers: OPUS_TIERS
            }
        });

        // Fable 5's deeper tiers round-trip without a 400 — the whole point of
        // the extended set.
        for (const level of ['xhigh', 'max']) {
            await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ thinkingLevel: level })
            })).resolves.toMatchObject({ status: 200, body: { thinkingLevel: level } });
        }

        // Backend rides the SAME chat_backend key the /chat-backend route uses.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backend: 'codex', codexModel: 'gpt-5.5' })
        })).resolves.toMatchObject({ status: 200, body: { backend: 'codex', codexModel: 'gpt-5.5' } });
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-backend`))
            .resolves.toEqual({ status: 200, body: { backend: 'codex' } });

        // A bad field rejects WITHOUT applying any other field in the body.
        const bad = await requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            // "ultra" used to be the invalid example here — it's a real codex
            // tier now (gpt-5.6-sol), so this needs a genuinely bogus value.
            body: JSON.stringify({ claudeModel: 'claude-opus-4-8', thinkingLevel: 'nonsense' })
        });
        expect(bad.status).toBe(400);
        // Backend is codex on gpt-5.5 now, which tops out at xhigh — so the
        // stored "max" (picked while on Fable 5) CLAMPS rather than being
        // forwarded. Sending it would 400 the codex turn at the OpenAI API.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`))
            .resolves.toMatchObject({
                status: 200,
                body: {
                    claudeModel: 'claude-fable-5',
                    thinkingLevel: 'default',
                    thinkingTiers: ['default', 'low', 'medium', 'high', 'xhigh']
                }
            });

        // Switching to a model that tops out at "high" CLAMPS the stored "max"
        // rather than handing Praxis a tier the backend would reject — codex
        // forwards this to the OpenAI API, which 400s an unsupported enum.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backend: 'claude-code', claudeModel: 'claude-haiku-4-5-20251001' })
        })).resolves.toMatchObject({
            status: 200,
            body: { thinkingLevel: 'default', thinkingTiers: ['default', 'low', 'medium', 'high'] }
        });
    });

    test('an unnameable codex model falls back to the conservative tier floor', async () => {
        useRegistry();
        const settings = {};
        const db = {
            getModelControlSetting: jest.fn(async (key) => settings[key] ?? null),
            setModelControlSetting: jest.fn(async (key, value) => { settings[key] = value; return value; }),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        // Codex with NO chat override and NO codex_default_model: the CLI picks
        // its own default, so we have no capability data for it. Praxis forwards
        // whatever we return verbatim, so offering the full union here could
        // send max/ultra to a model that 400s on it.
        const empty = await requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backend: 'codex', codexModel: '' })
        });
        expect(empty.status).toBe(200);
        expect(empty.body.thinkingTiers).toEqual(['default', 'low', 'medium', 'high']);
        for (const risky of ['xhigh', 'max', 'ultra']) {
            expect(empty.body.thinkingTiers).not.toContain(risky);
        }

        // Storing a deep tier while unnameable must CLAMP, not pass through.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ thinkingLevel: 'max' })
        })).resolves.toMatchObject({ status: 200, body: { thinkingLevel: 'default' } });

        // Naming the model re-opens its real tiers — the floor is a fallback,
        // not a cap.
        await expect(requestJson(`${handle.baseUrl}/api/model-control/chat-config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ codexModel: 'gpt-5.6-sol', thinkingLevel: 'ultra' })
        })).resolves.toMatchObject({
            status: 200,
            body: {
                thinkingLevel: 'ultra',
                thinkingTiers: ['default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
            }
        });
    });

    test('codex roster comes from the model registry, in the CLI order, without hidden models', () => {
        const { useModelRegistryFixture } = require('./fixtures/model-registry');
        const { listCodexModels } = require('../routes/model-control');
        // No registry yet: nothing to offer rather than a stale hand-kept list.
        expect(listCodexModels()).toEqual([]);
        const cleanup = useModelRegistryFixture();
        try {
            const live = listCodexModels();
            expect(live.map((m) => m.id)).toEqual([
                'gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
                'gpt-5.4-mini', 'gpt-5.3-codex-spark', 'gpt-5.5',
            ]);
            expect(live[0]).toEqual({
                id: 'gpt-6-astra', label: 'GPT-6 Astra', defaultEffort: 'medium',
                efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], current: true,
            });
            // A model the CLI marks for upgrade is listed last and says where to go.
            expect(live.at(-1)).toEqual(expect.objectContaining({ id: 'gpt-5.5', current: false, deprecated: true, upgradeTo: 'gpt-5.6-sol' }));
        } finally {
            cleanup();
        }
    });

    test('serves the antigravity model roster', async () => {
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db: {} }));
        handle = await listen(app);

        const { useModelRegistryFixture } = require('./fixtures/model-registry');
        const cleanup = useModelRegistryFixture();
        try {
            const res = await requestJson(`${handle.baseUrl}/api/model-control/antigravity-models`);
            expect(res.status).toBe(200);
            // Display names, the form The Nexus stores and agy pins, in the CLI's order.
            expect(res.body.models).toEqual([
                'Gemini 4 Argon (Medium)', 'Gemini 4 Argon (High)', 'Gemini 4 Argon (Low)', 'GPT-OSS 120B (Medium)',
            ]);
            expect(res.body.source).toMatch(/^model registry /);

            const all = await requestJson(`${handle.baseUrl}/api/model-control/available-models`);
            expect(all.status).toBe(200);
            expect(Object.keys(all.body.executors)).toEqual(['claude-code', 'codex', 'antigravity']);
        } finally {
            cleanup();
        }
        // Without a registry the route says so instead of serving a stale list.
        const missing = await requestJson(`${handle.baseUrl}/api/model-control/available-models`);
        expect(missing.status).toBe(404);
    });

    test('says why there is no model registry when available-models 404s', async () => {
        const fs = require('fs');
        const os = require('os');
        const path = require('path');
        const { resetModelRegistryCache } = require('../services/model-registry');
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db: {} }));
        handle = await listen(app);
        const url = `${handle.baseUrl}/api/model-control/available-models`;

        // No file yet: the reason names the path Praxis writes.
        const absent = process.env.PRAXIS_MODEL_REGISTRY_PATH;
        const none = await requestJson(url);
        expect(none).toEqual({ status: 404, body: { error: `no model registry file at ${absent} (Praxis has not written one yet)` } });

        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-model-registry-unusable-'));
        const previous = process.env.PRAXIS_MODEL_REGISTRY_PATH;
        try {
            // A half-written file: the reason says it could not be read, and why.
            const truncated = path.join(dir, 'truncated.json');
            fs.writeFileSync(truncated, '{"schemaVersion": 1, "executors": ');
            process.env.PRAXIS_MODEL_REGISTRY_PATH = truncated;
            resetModelRegistryCache();
            const broken = await requestJson(url);
            expect(broken.status).toBe(404);
            expect(broken.body.error).toContain(`the model registry file at ${truncated} could not be read (`);
            expect(broken.body.error).toMatch(/could not be read \(.+\)$/);

            // A file in another shape: the reason says which shape it expected.
            const otherShape = path.join(dir, 'other-shape.json');
            fs.writeFileSync(otherShape, JSON.stringify({ schemaVersion: 2, generatedAt: '2026-12-10T10:00:00.000Z' }));
            process.env.PRAXIS_MODEL_REGISTRY_PATH = otherShape;
            resetModelRegistryCache();
            const wrong = await requestJson(url);
            expect(wrong).toEqual({
                status: 404,
                body: { error: `the model registry file at ${otherShape} is not a schemaVersion 1 registry with an executors list` },
            });
        } finally {
            process.env.PRAXIS_MODEL_REGISTRY_PATH = previous;
            resetModelRegistryCache();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    test('serves a registry Praxis writes between the first read and the 404 reason', async () => {
        const modelRegistry = require('../services/model-registry');
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db: {} }));
        handle = await listen(app);
        const url = `${handle.baseUrl}/api/model-control/available-models`;
        useRegistry();

        // The route's first read misses (the file was not there yet); by the time
        // it asks why, the file reads, so there is no reason to give. It reads again
        // and serves the registry instead of a 404 whose text is not a reason.
        const late = jest.spyOn(modelRegistry, 'readModelRegistry').mockReturnValueOnce(null);
        try {
            const served = await requestJson(url);
            expect(served.status).toBe(200);
            expect(Object.keys(served.body.executors)).toEqual(['claude-code', 'codex', 'antigravity']);
            expect(late).toHaveBeenCalledTimes(2);
        } finally {
            late.mockRestore();
        }

        // Both of the route's reads miss while the reason check reads the file (it
        // changed twice mid-request): a 503 that says to ask again, not a 404, since
        // the registry is there and a 404's reason reads as a missing one.
        const flapping = jest.spyOn(modelRegistry, 'readModelRegistry').mockReturnValue(null);
        try {
            const again = await requestJson(url);
            expect(again).toEqual({ status: 503, body: { error: 'the model registry changed while the Nexus API read it; ask again' } });
        } finally {
            flapping.mockRestore();
        }
    });

    test('updates global and project role aliases', async () => {
        const db = {
            upsertModelAlias: jest.fn(async (record) => ({ alias: record.alias, ...record })),
            upsertProjectModelAlias: jest.fn(async (projectId, record) => ({ project_id: projectId, alias: record.alias, ...record })),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        await expect(requestJson(`${handle.baseUrl}/api/model-control/aliases/coder`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'model:anthropic-claude-sonnet', description: 'Default coding model' })
        })).resolves.toEqual({
            status: 200,
            body: {
                alias: 'coder',
                target: 'model:anthropic-claude-sonnet',
                description: 'Default coding model'
            }
        });

        await expect(requestJson(`${handle.baseUrl}/api/model-control/projects/project-1/aliases/coder`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: 'model:local-llama', description: 'Offline project coder' })
        })).resolves.toEqual({
            status: 200,
            body: {
                project_id: 'project-1',
                alias: 'coder',
                target: 'model:local-llama',
                description: 'Offline project coder'
            }
        });
    });

    test('returns recent model execution snapshots for the control center', async () => {
        const db = {
            getModelExecutionSnapshots: jest.fn(async (filters) => ({
                snapshots: [{
                    id: 'snapshot-1',
                    requested_assignment: 'alias:coder',
                    resolved_model_id: 'anthropic-claude-sonnet',
                    provider: 'anthropic',
                    api_model_id: 'claude-sonnet-4-6',
                    source: 'project_alias',
                    fallback_used: false,
                    local_only_active: false,
                    project_id: 'project-1',
                    task_id: 'task-1',
                    created_at: '2026-05-22T12:00:00.000Z'
                }],
                total: 1,
                limit: filters.limit,
                offset: filters.offset
            })),
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        await expect(requestJson(`${handle.baseUrl}/api/model-control/executions?projectId=project-1&limit=5&offset=0`))
            .resolves.toEqual({
                status: 200,
                body: {
                    snapshots: [{
                        id: 'snapshot-1',
                        requested_assignment: 'alias:coder',
                        resolved_model_id: 'anthropic-claude-sonnet',
                        provider: 'anthropic',
                        api_model_id: 'claude-sonnet-4-6',
                        source: 'project_alias',
                        fallback_used: false,
                        local_only_active: false,
                        project_id: 'project-1',
                        task_id: 'task-1',
                        created_at: '2026-05-22T12:00:00.000Z'
                    }],
                    total: 1,
                    limit: 5,
                    offset: 0
                }
            });
        expect(db.getModelExecutionSnapshots).toHaveBeenCalledWith({
            projectId: 'project-1',
            limit: 5,
            offset: 0
        });
    });

    test('runs the manual model source sync for the control center', async () => {
        const db = {};
        const syncModelSources = jest.fn(async ({ db: injectedDb }) => ({
            models: [{ id: 'openrouter-nemotron-ultra', provider: 'OpenRouter', apiModelId: 'nvidia/nemotron-3-ultra-550b-a55b:free' }],
            providers: [
                { provider: 'cli registry', status: 'ok', rawCount: 20, modelCount: 18 },
                { provider: 'openrouter', status: 'ok', rawCount: 1, modelCount: 1 }
            ],
            summary: { 'cli registry': '18 current CLI models', openrouter: '1 free models' },
            deactivated: 0,
            elapsedMs: 12,
            discoveredAt: '2026-10-30T12:00:00.000Z',
            dbInjected: injectedDb === db
        }));
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db, syncModelSources }));
        handle = await listen(app);

        const { status, body } = await requestJson(`${handle.baseUrl}/api/model-control/discover`, { method: 'POST' });
        expect(status).toBe(200);
        expect(body.dbInjected).toBe(true);
        expect(body.providers.map(p => p.provider)).toEqual(['cli registry', 'openrouter']);
        expect(syncModelSources).toHaveBeenCalledWith({ db });
    });

    test('returns budget status from the existing usage ledger', async () => {
        const db = {
            getModelControlSetting: jest.fn(async () => ({
                enabled: true,
                budget: { dailyTokenLimit: 1000, providerLimits: { anthropic: { dailyTokenLimit: 200 } } }
            })),
            getProjectModelControlSetting: jest.fn(async () => null),
            getUsageStats: jest.fn(async () => [
                { model: 'claude-sonnet', input_tokens: 120, output_tokens: 90, total_tokens: 210 },
                { model: 'gemini-pro', input_tokens: 10, output_tokens: 5, total_tokens: 15 }
            ])
        };
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db }));
        handle = await listen(app);

        await expect(requestJson(`${handle.baseUrl}/api/model-control/budget-status`))
            .resolves.toEqual({
                status: 200,
                body: expect.objectContaining({
                    dailyTokensUsed: 225,
                    dailyTokenLimit: 1000,
                    exceeded: false,
                    byProvider: expect.objectContaining({
                        anthropic: expect.objectContaining({
                            dailyTokensUsed: 210,
                            dailyTokenLimit: 200,
                            exceeded: true
                        }),
                        google: expect.objectContaining({
                            dailyTokensUsed: 15,
                            exceeded: false
                        })
                    })
                })
            });
    });

    test('runs resolve-only and live model-control probes', async () => {
        const db = {
            getModelControlSetting: jest.fn(async () => null),
            getProjectModelControlSetting: jest.fn(async () => null),
            getModel: jest.fn(async () => ({
                id: 'local-llama',
                provider: 'local',
                api_model_id: 'llama3.2',
                name: 'Local Llama',
                capabilities: { chat: true, local: true },
                is_active: true,
                availability_status: 'available'
            })),
            getModels: jest.fn(async () => []),
            getModelAliases: jest.fn(async () => []),
            getProjectModelAliases: jest.fn(async () => []),
            getUsageStats: jest.fn(async () => []),
            createModelExecutionSnapshot: jest.fn(async (snapshot) => ({ id: 'snapshot-1', ...snapshot })),
        };
        const callAI = jest.fn(async () => ({
            text: 'probe ok',
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        }));
        const createModelControlRouter = require('../routes/model-control');
        const app = express();
        app.use(express.json());
        app.use('/api/model-control', createModelControlRouter({ db, callAI }));
        handle = await listen(app);

        await expect(requestJson(`${handle.baseUrl}/api/model-control/probe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'resolve', model_assignment: 'model:local-llama', projectId: 'project-1' })
        })).resolves.toEqual({
            status: 200,
            body: expect.objectContaining({
                mode: 'resolve',
                live: false,
                resolved: expect.objectContaining({
                    resolvedModelId: 'local-llama',
                    provider: 'local',
                    apiModelId: 'llama3.2'
                })
            })
        });
        expect(callAI).not.toHaveBeenCalled();
        expect(db.createModelExecutionSnapshot).not.toHaveBeenCalled();

        await expect(requestJson(`${handle.baseUrl}/api/model-control/probe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'live', model_assignment: 'model:local-llama', projectId: 'project-1', prompt: 'Say probe ok.' })
        })).resolves.toEqual({
            status: 200,
            body: expect.objectContaining({
                mode: 'live',
                live: true,
                response: 'probe ok',
                finish_reason: null,
                truncated: false,
                snapshot: expect.objectContaining({ id: 'snapshot-1', project_id: 'project-1' }),
                resolved: expect.objectContaining({
                    resolvedModelId: 'local-llama',
                    provider: 'local'
                })
            })
        });
        expect(callAI).toHaveBeenCalledWith(
            expect.objectContaining({ provider: 'local', apiModelId: 'llama3.2' }),
            'Say probe ok.',
            expect.any(String),
            [],
            { returnFullResult: true }
        );
        expect(db.createModelExecutionSnapshot).toHaveBeenCalledWith(expect.objectContaining({
            requested_assignment: 'model:local-llama',
            resolved_model_id: 'local-llama',
            provider: 'local',
            project_id: 'project-1',
            command_id: 'model-control-probe'
        }));
    });

    // The reason used to be stored cut to its first 300 characters.
    test('stores and returns a long Fable availability reason whole', async () => {
        // The PUT pings Praxis to refresh STATE.md; keep that off the live Praxis.
        const praxisClient = require('../services/praxis-client');
        const ping = jest.spyOn(praxisClient, 'praxisFetch').mockResolvedValue({ ok: true });
        try {
            const settings = new Map();
            const db = {
                getModelControlSetting: jest.fn(async (key) => settings.get(key) ?? null),
                setModelControlSetting: jest.fn(async (key, value) => { settings.set(key, value); return value; }),
            };
            const createModelControlRouter = require('../routes/model-control');
            const app = express();
            app.use(express.json());
            app.use('/api/model-control', createModelControlRouter({ db }));
            handle = await listen(app);

            const reason = `${'Fable credits ran out mid-sprint; the renewal is booked with the account team. '.repeat(10)}END`;
            expect(reason.length).toBeGreaterThan(300);
            const until = new Date(Date.now() + 86_400_000).toISOString();
            const put = await requestJson(`${handle.baseUrl}/api/model-control/fable-availability`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ out: true, until, reason })
            });
            expect(put).toEqual({ status: 200, body: { out: true, until, reason } });
            expect(db.setModelControlSetting).toHaveBeenCalledWith('fable_availability', { out: true, until, reason });
            await expect(requestJson(`${handle.baseUrl}/api/model-control/fable-availability`))
                .resolves.toEqual({ status: 200, body: { out: true, until, reason } });
            expect(ping).toHaveBeenCalledWith('/api/state-doc/refresh', expect.objectContaining({ method: 'POST' }));
        } finally {
            ping.mockRestore();
        }
    });
});
