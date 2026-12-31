import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type LlamaModel = NonNullable<Parameters<ExtensionAPI["registerProvider"]>[1]["models"]>[number];

export const TEMPLATE_THINKING_LEVEL_MAP = {
	minimal: null,
	low: null,
	high: null,
	xhigh: null,
} satisfies NonNullable<LlamaModel["thinkingLevelMap"]>;

export type MutableModelMetadata = {
	reasoning: boolean;
	thinkingLevelMap?: LlamaModel["thinkingLevelMap"];
	compat?: LlamaModel["compat"];
	contextWindow: number;
	maxTokens: number;
};

export type TemplateThinkingConfig = {
	thinkingLevelMap: NonNullable<LlamaModel["thinkingLevelMap"]>;
	compat: NonNullable<LlamaModel["compat"]>;
	defaultThinkingLevel?: keyof NonNullable<LlamaModel["thinkingLevelMap"]>;
};

const REASONING_EFFORT_LEVELS = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function templateEffortLevels(template: string): Set<string> {
	const levels = new Set<string>();
	const pattern = new RegExp(`(["'])(${REASONING_EFFORT_LEVELS.join("|")})\\1`, "g");
	for (const match of template.matchAll(pattern)) {
		if (match[2]) {
			levels.add(match[2]);
		}
	}
	return levels;
}

export function resolveTemplateThinking(props: {
	chat_template?: string;
	chat_template_caps?: {
		supports_reasoning_effort?: boolean;
		supports_preserve_reasoning?: boolean;
		reasoning_effort_levels?: string[];
	};
}): TemplateThinkingConfig | null {
	const template = props.chat_template ?? "";
	const caps = props.chat_template_caps;
	const templateLevels = template.includes("reasoning_effort")
		? templateEffortLevels(template)
		: new Set<string>();
	const levels = caps?.reasoning_effort_levels ?? [...templateLevels];
	const supported = new Set(levels);
	if (caps?.reasoning_effort_levels !== undefined) {
		for (const level of ["off", "none"]) {
			if (templateLevels.has(level)) {
				supported.add(level);
			}
		}
	}

	if (supported.size > 0) {
		const mappedLevel = (level: string): string | null => {
			if (supported.has(level)) {
				return level;
			}
			if (level === "medium" && supported.has("high")) {
				return "high";
			}
			if (level === "xhigh" && supported.has("max")) {
				return "max";
			}
			return null;
		};
		const off = supported.has("off") ? "off" : supported.has("none") ? "none" : undefined;
		const thinkingLevelMap = {
			...(off === undefined ? {} : { off }),
			minimal: mappedLevel("minimal"),
			low: mappedLevel("low"),
			medium: mappedLevel("medium"),
			high: mappedLevel("high"),
			xhigh: mappedLevel("xhigh"),
			max: mappedLevel("max"),
		} satisfies NonNullable<LlamaModel["thinkingLevelMap"]>;
		const defaultThinkingLevel =
			thinkingLevelMap.medium !== null
				? "medium"
				: (["high", "low", "xhigh", "minimal"] as const).find(
						(level) => thinkingLevelMap[level] !== null,
					);
		const chatTemplateKwargs: NonNullable<LlamaModel["compat"]>["chatTemplateKwargs"] = {
			enable_thinking: { $var: "thinking.enabled" },
			reasoning_effort: { $var: "thinking.effort" },
		};
		if (
			caps?.supports_preserve_reasoning === true ||
			template.includes("preserve_thinking") ||
			template.includes("preserve_reasoning")
		) {
			chatTemplateKwargs.preserve_thinking = true;
		}

		return {
			thinkingLevelMap,
			compat: {
				thinkingFormat: "chat-template",
				supportsReasoningEffort: false,
				chatTemplateKwargs,
			},
			defaultThinkingLevel,
		};
	}

	if (template.includes("enable_thinking")) {
		return {
			thinkingLevelMap: TEMPLATE_THINKING_LEVEL_MAP,
			compat: { thinkingFormat: "qwen-chat-template" },
			defaultThinkingLevel: "medium",
		};
	}
	return null;
}

export function applyTemplateThinkingSupport(model: MutableModelMetadata, config: TemplateThinkingConfig): void {
	model.reasoning = true;
	model.thinkingLevelMap = config.thinkingLevelMap;
	model.compat = {
		...model.compat,
		...config.compat,
	};
}