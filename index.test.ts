import assert from "node:assert/strict";
import test from "node:test";

import extension from "./index.ts";

const MODEL_ID = "test-model";

function jsonResponse(payload: unknown, status = 200): Response {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function modelList(models = [{ id: MODEL_ID, status: { value: "loaded" } }]) {
	return {
		models: [{ name: MODEL_ID, model: MODEL_ID, capabilities: [] }],
		data: models,
	};
}

async function createHarness(t: any, route: (request: any) => Promise<Response> | Response) {
	const originalFetch = globalThis.fetch;
	const originalWarn = console.warn;
	const requests: any[] = [];
	const warnings: string[] = [];
	const providers: any[] = [];
	const commands = new Map<string, any>();
	const handlers = new Map<string, any>();
	const notifications: any[] = [];
	const widgets: any[] = [];
	let thinkingLevel = "off";

	globalThis.fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		const request = { url, init, signal: init?.signal };
		requests.push(request);
		return route(request);
	};
	console.warn = (...args) => warnings.push(args.join(" "));
	t.after(() => {
		globalThis.fetch = originalFetch;
		console.warn = originalWarn;
	});

	const theme = { fg: (_color: string, text: string) => text };
	const ui = {
		theme,
		requestRender: () => undefined,
		notify: (message: string, type?: string) => notifications.push({ message, type }),
		setWidget: (id: string, widget: any) => widgets.push({ id, widget }),
	};
	const ctx = { ui };
	const pi = {
		registerCommand: (name: string, command: any) => commands.set(name, command),
		registerProvider: (id: string, provider: any) => providers.push({ id, provider }),
		on: (name: string, handler: any) => handlers.set(name, handler),
		getThinkingLevel: () => thinkingLevel,
		setThinkingLevel: (level: string) => {
			thinkingLevel = level;
		},
	};

	await extension(pi as any);
	return {
		commands,
		ctx,
		handlers,
		notifications,
		providers,
		requests,
		warnings,
		widgets,
		get thinkingLevel() {
			return thinkingLevel;
		},
	};
}

function latestProvider(harness: any) {
	return harness.providers.at(-1)?.provider;
}

function selectedModel(model: any) {
	return { ...model, provider: "llama-cpp" };
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
	for (let attempt = 0; attempt < 50; attempt++) {
		if (predicate()) {
			return;
		}
		await new Promise((resolve) => setImmediate(resolve));
	}
	assert.fail(message);
}

test("startup discovers provider models, names, modalities, and token limits", async (t) => {
	const harness = await createHarness(t, ({ url }) => {
		assert.equal(url.pathname, "/v1/models");
		return jsonResponse({
			models: [{ name: MODEL_ID, model: MODEL_ID, capabilities: ["multimodal"] }],
			data: [
				{
					id: MODEL_ID,
					aliases: ["Friendly"],
					status: { value: "loaded" },
					meta: { n_ctx: 32768 },
				},
				{ id: "fallback-model", status: { value: "unknown" } },
			],
		});
	});

	const provider = latestProvider(harness);
	assert.equal(provider.name, "llama.cpp");
	assert.equal(provider.api, "openai-completions");
	assert.deepEqual(provider.models[0], {
		id: MODEL_ID,
		name: "Friendly (image) (loaded)",
		reasoning: false,
		thinkingLevelMap: undefined,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32768,
		maxTokens: 16384,
		compat: undefined,
		status: { value: "loaded" },
	});
	assert.equal(provider.models[1].contextWindow, 8192);
	assert.equal(provider.models[1].maxTokens, 8192);
});

test("startup does not register a provider for failed, invalid, empty, or unreachable model lists", async (t) => {
	for (const scenario of ["http", "invalid", "empty", "network"]) {
		await t.test(scenario, async (subtest) => {
			const harness = await createHarness(subtest, () => {
				if (scenario === "http") return jsonResponse({}, 503);
				if (scenario === "invalid") return jsonResponse({ data: [{ id: 2 }] });
				if (scenario === "empty") return jsonResponse({ data: [] });
				throw new Error("offline");
			});
			assert.equal(harness.providers.length, 0, `${scenario} response must not register a provider`);
		});
	}
});

test("/model refresh keeps previously discovered thinking metadata", async (t) => {
	let modelRequests = 0;
	const harness = await createHarness(t, ({ url }) => {
		if (url.pathname === "/v1/models") {
			modelRequests++;
			return jsonResponse(modelList());
		}
		return jsonResponse({
			chat_template: "{{ reasoning_effort }}",
			chat_template_caps: { reasoning_effort_levels: ["low", "high"] },
		});
	});

	harness.handlers.get("model_select")({ model: selectedModel(latestProvider(harness).models[0]) }, harness.ctx);
	await waitFor(() => harness.providers.length > 1, "model metadata should re-register the provider");
	await harness.handlers.get("input")({ text: " /MODEL " }, harness.ctx);

	assert.equal(modelRequests, 2);
	assert.equal(latestProvider(harness).models[0].reasoning, true);
	assert.equal(latestProvider(harness).models[0].thinkingLevelMap.medium, "high");
	assert.equal(latestProvider(harness).models[0].compat.thinkingFormat, "chat-template");
});

test("model_select discovers props, updates context and thinking, and ignores other providers", async (t) => {
	const harness = await createHarness(t, ({ url }) => {
		if (url.pathname === "/v1/models") return jsonResponse(modelList());
		return jsonResponse({
			default_generation_settings: { n_ctx: 12288 },
			chat_template: "{{ reasoning_effort }}",
			chat_template_caps: {
				reasoning_effort_levels: ["low", "high"],
				supports_preserve_reasoning: true,
			},
		});
	});
	const model = latestProvider(harness).models[0];
	const select = harness.handlers.get("model_select");
	select({ model: { ...model, provider: "other" } }, harness.ctx);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(harness.requests.filter((request) => request.url.pathname === "/props").length, 0);

	select({ model: selectedModel(model) }, harness.ctx);
	await waitFor(() => harness.providers.length > 1, "props discovery should register updated metadata");

	assert.equal(harness.requests.filter((request) => request.url.pathname === "/props").length, 1);
	assert.equal(harness.requests.at(-1).url.searchParams.get("autoload"), "false");
	assert.equal(latestProvider(harness).models[0].contextWindow, 12288);
	assert.equal(latestProvider(harness).models[0].maxTokens, 12288);
	assert.equal(harness.thinkingLevel, "medium");
	assert.equal(latestProvider(harness).models[0].compat.chatTemplateKwargs.preserve_thinking, true);
});

test("before_agent_start copies cached metadata without fetching props again", async (t) => {
	const harness = await createHarness(t, ({ url }) => {
		if (url.pathname === "/v1/models") return jsonResponse(modelList());
		return jsonResponse({
			default_generation_settings: { n_ctx: 10000 },
			chat_template_caps: { reasoning_effort_levels: ["low", "high"] },
		});
	});
	const model = latestProvider(harness).models[0];
	harness.handlers.get("model_select")({ model: selectedModel(model) }, harness.ctx);
	await waitFor(() => harness.providers.length > 1, "initial props discovery should finish");

	const activeModel = { ...latestProvider(harness).models[0], provider: "llama-cpp" };
	await harness.handlers.get("before_agent_start")({}, { ...harness.ctx, model: activeModel });

	assert.equal(harness.requests.filter((request) => request.url.pathname === "/props").length, 1);
	assert.equal(activeModel.contextWindow, 10000);
	assert.equal(activeModel.reasoning, true);
});

test("props errors notify except for an expected autoload cancellation", async (t) => {
	for (const scenario of ["not-found", "invalid", "autoload-cancel"]) {
		await t.test(scenario, async (subtest) => {
			const harness = await createHarness(subtest, ({ url }) => {
				if (url.pathname === "/v1/models") {
					return jsonResponse(modelList([{ id: MODEL_ID, status: { value: "unknown" } }]));
				}
				if (url.pathname === "/models/sse") return jsonResponse({}, 404);
				if (scenario === "not-found") return jsonResponse({}, 404);
				if (scenario === "invalid") return jsonResponse({ default_generation_settings: { n_ctx: "bad" } });
				return jsonResponse({}, 500);
			});
			harness.handlers.get("model_select")(
				{ model: selectedModel(latestProvider(harness).models[0]) },
				harness.ctx,
			);
			await waitFor(
				() => harness.requests.some((request) => request.url.pathname === "/props"),
				"model selection should fetch props",
			);
			await new Promise((resolve) => setImmediate(resolve));
			if (scenario === "autoload-cancel") {
				assert.equal(harness.notifications.length, 0);
			} else {
				assert.equal(harness.notifications.length, 1);
				assert.match(harness.notifications[0].message, /\/props/);
			}
		});
	}
});

test("SSE HTTP errors show a well-formed warning", async (t) => {
	const harness = await createHarness(t, ({ url }) => {
		if (url.pathname === "/v1/models") {
			return jsonResponse(modelList([{ id: MODEL_ID, status: { value: "unknown" } }]));
		}
		if (url.pathname === "/models/sse") return jsonResponse({}, 503);
		return jsonResponse({}, 500);
	});
	harness.handlers.get("model_select")(
		{ model: selectedModel(latestProvider(harness).models[0]) },
		harness.ctx,
	);
	await waitFor(() => harness.notifications.length > 0, "SSE errors should notify the user");

	assert.deepEqual(harness.notifications, [
		{ message: "[llama-cpp] loading progress 503", type: "warning" },
	]);
});

test("llama-version reports valid and malformed build info, HTTP errors, and fetch failures", async (t) => {
	for (const scenario of ["valid", "malformed", "http", "network"]) {
		await t.test(scenario, async (subtest) => {
			const harness = await createHarness(subtest, ({ url }) => {
				if (url.pathname === "/v1/models") return jsonResponse({ data: [] });
				if (scenario === "http") return jsonResponse({}, 503);
				if (scenario === "network") throw new Error("offline");
				return jsonResponse({ build_info: scenario === "valid" ? "b123-abcdef" : "broken" });
			});
			const command = harness.commands.get("llama-version");
			if (scenario === "network") {
				await assert.doesNotReject(command.handler("", harness.ctx));
				assert.match(harness.notifications[0].message, /failed/);
			} else {
				await command.handler("", harness.ctx);
				assert.equal(harness.notifications.length, 1);
				assert.match(
					harness.notifications[0].message,
					scenario === "valid" ? /Build number: 123, Commit hash: abcdef/ : scenario === "malformed" ? /Malformed build info/ : /returned 503/,
				);
			}
		});
	}
});

test("SSE loading progress updates the lazily-created loader", async (t) => {
	let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
	let finishProps: ((response: Response) => void) | undefined;
	let widget: any;
	const harness = await createHarness(t, ({ url }) => {
		if (url.pathname === "/v1/models") {
			return jsonResponse(modelList([{ id: MODEL_ID, status: { value: "unknown" } }]));
		}
		if (url.pathname === "/models/sse") {
			return new Response(
				new ReadableStream<Uint8Array>({
					start(controller) {
						streamController = controller;
					},
				}),
			);
		}
		return new Promise<Response>((resolve) => {
			finishProps = resolve;
		});
	});
	t.after(() => {
		widget?.dispose();
		finishProps?.(jsonResponse({}));
	});
	const model = latestProvider(harness).models[0];
	harness.handlers.get("model_select")({ model: selectedModel(model) }, harness.ctx);
	await waitFor(() => !!streamController, "SSE request should open a stream");
	const widgetFactory = harness.widgets.findLast((entry) => typeof entry.widget === "function")?.widget;
	assert.ok(widgetFactory, "loading widget factory should be registered");
	widget = widgetFactory(harness.ctx.ui, harness.ctx.ui.theme);
	streamController!.enqueue(
		new TextEncoder().encode(
			`data: ${JSON.stringify({
				model: MODEL_ID,
				event: "progress",
				data: { status: "loading", progress: { current: "text_model", value: 0.37 } },
			})}\n\n`,
		),
	);
	await new Promise((resolve) => setImmediate(resolve));
	const rendered = widget.render(100).join(" ");
	assert.match(rendered, /Loading weights \(37%\)/);

	streamController!.close();
	finishProps!(jsonResponse({}));
});

test("session_shutdown aborts the newest in-flight props request", async (t) => {
	const harness = await createHarness(t, ({ url, signal }) => {
		if (url.pathname === "/v1/models") {
			return jsonResponse({
				data: [
					{ id: "first", status: { value: "unknown" } },
					{ id: "second", status: { value: "unknown" } },
				],
			});
		}
		if (url.pathname === "/models/sse") return jsonResponse({}, 404);
		return new Promise<Response>((_resolve, reject) => {
			signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
				once: true,
			});
		});
	});
	t.after(() => harness.handlers.get("session_shutdown")());
	const models = latestProvider(harness).models;
	const select = harness.handlers.get("model_select");
	select({ model: selectedModel(models[0]) }, harness.ctx);
	const propsRequests = () => harness.requests.filter((request) => request.url.pathname === "/props");
	await waitFor(() => propsRequests().length === 1, "first props request should start");
	const firstPropsRequest = propsRequests()[0];
	select({ model: selectedModel(models[1]) }, harness.ctx);
	await waitFor(() => propsRequests().length === 2, "second props request should start");
	await waitFor(() => firstPropsRequest.signal.aborted, "replacing the request should abort the first props request");
	await new Promise((resolve) => setImmediate(resolve));

	harness.handlers.get("session_shutdown")();
	assert.equal(propsRequests()[1].signal.aborted, true);
});