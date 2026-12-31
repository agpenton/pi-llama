import assert from "node:assert/strict";
import test from "node:test";

import { applyTemplateThinkingSupport, resolveTemplateThinking } from "./thinking.ts";

test("maps advertised Qwen-style effort levels and template off literal", () => {
	const config = resolveTemplateThinking({
		chat_template: "{{ reasoning_effort in ['off', 'low', 'high', 'xhigh'] }}",
		chat_template_caps: {
			reasoning_effort_levels: ["low", "high", "xhigh"],
			supports_preserve_reasoning: true,
		},
	});

	assert.deepEqual(config?.thinkingLevelMap, {
		off: "off",
		minimal: null,
		low: "low",
		medium: "high",
		high: "high",
		xhigh: "xhigh",
		max: null,
	});
	assert.equal(config?.defaultThinkingLevel, "medium");
	assert.deepEqual(config?.compat.chatTemplateKwargs, {
		enable_thinking: { $var: "thinking.enabled" },
		reasoning_effort: { $var: "thinking.effort" },
		preserve_thinking: true,
	});
});

test("maps none to Pi off and selects the first available default", () => {
	const config = resolveTemplateThinking({
		chat_template_caps: { reasoning_effort_levels: ["none", "low"] },
	});

	assert.deepEqual(config?.thinkingLevelMap, {
		off: "none",
		minimal: null,
		low: "low",
		medium: null,
		high: null,
		xhigh: null,
		max: null,
	});
	assert.equal(config?.defaultThinkingLevel, "low");
});

test("falls back to effort literals in templates when capabilities are absent", () => {
	const config = resolveTemplateThinking({
		chat_template:
			"{{ reasoning_effort in ['off', 'minimal', 'low', 'high', 'xhigh'] }} {{ preserve_thinking }}",
	});

	assert.equal(config?.thinkingLevelMap.off, "off");
	assert.equal(config?.thinkingLevelMap.minimal, "minimal");
	assert.equal(config?.thinkingLevelMap.medium, "high");
	assert.equal(config?.thinkingLevelMap.xhigh, "xhigh");
	assert.equal(config?.defaultThinkingLevel, "medium");
	assert.equal(config?.compat.chatTemplateKwargs?.preserve_thinking, true);
});

test("maps xhigh to max only when max is advertised", () => {
	const config = resolveTemplateThinking({
		chat_template_caps: { reasoning_effort_levels: ["high", "max"] },
	});

	assert.equal(config?.thinkingLevelMap.xhigh, "max");
	assert.equal(config?.thinkingLevelMap.max, "max");
	assert.equal(config?.defaultThinkingLevel, "medium");
});

test("does not send preserve_thinking unless support is advertised", () => {
	const config = resolveTemplateThinking({
		chat_template_caps: { reasoning_effort_levels: ["low", "high"] },
	});

	assert.equal(config?.compat.chatTemplateKwargs?.preserve_thinking, undefined);
});

test("retains the binary toggle for enable_thinking-only templates", () => {
	const config = resolveTemplateThinking({ chat_template: "{{ enable_thinking }}" });

	assert.deepEqual(config?.thinkingLevelMap, {
		minimal: null,
		low: null,
		high: null,
		xhigh: null,
	});
	assert.deepEqual(config?.compat, { thinkingFormat: "qwen-chat-template" });
	assert.equal(config?.defaultThinkingLevel, "medium");
});

test("does not mark templates without thinking controls as reasoning-capable", () => {
	assert.equal(resolveTemplateThinking({ chat_template: "{{ prompt }}" }), null);
});

test("merges template thinking metadata with existing model compatibility", () => {
	const config = resolveTemplateThinking({
		chat_template_caps: { reasoning_effort_levels: ["low", "high"] },
	});
	const model = {
		reasoning: false,
		contextWindow: 8192,
		maxTokens: 4096,
		compat: { supportsTools: true },
	};

	assert.ok(config);
	applyTemplateThinkingSupport(model, config);

	assert.equal(model.reasoning, true);
	assert.deepEqual(model.thinkingLevelMap, config.thinkingLevelMap);
	assert.deepEqual(model.compat, { supportsTools: true, ...config.compat });
});