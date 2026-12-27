import { RUBBER_DUCK_AGENT_ID } from "./constants"
import type { ModelRef, ModelStrategy, RubberDuckConfig } from "./types"

/**
 * Defaults mirror GitHub Copilot's rubber-duck defaults, with auto-invoke
 * enabled by default in this plugin:
 * - builtInAgents.rubberDuck: true
 * - builtInAgents.rubberDuckAutoInvoke: true
 * - subagents.agents["rubber-duck"].model: "complementary"
 */
export const DEFAULT_CONFIG: Readonly<RubberDuckConfig> = Object.freeze({
  enabled: true,
  subagentDisabled: false,
  autoInvoke: true,
  modelStrategy: "complementary",
  model: undefined,
})

/**
 * Parse an OpenCode model reference such as `anthropic/claude-sonnet-5-5#high`.
 * The provider is the segment before the first slash, so model ids may contain slashes.
 */
export function parseModelRef(value: unknown): ModelRef | undefined {
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    const providerID =
      typeof record.providerID === "string"
        ? record.providerID
        : typeof record.providerId === "string"
          ? record.providerId
          : undefined
    const id =
      typeof record.id === "string"
        ? record.id
        : typeof record.modelID === "string"
          ? record.modelID
          : typeof record.modelId === "string"
            ? record.modelId
            : undefined
    const variant = typeof record.variant === "string" && record.variant.length > 0 ? record.variant : undefined
    if (!providerID || !id) return undefined
    return variant ? { providerID, id, variant } : { providerID, id }
  }
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  const [beforeVariant, ...variantParts] = trimmed.split("#")
  if (beforeVariant === undefined) return undefined
  const variant = variantParts.length > 0 ? variantParts.join("#") : undefined
  const slash = beforeVariant.indexOf("/")
  if (slash <= 0 || slash === beforeVariant.length - 1) return undefined
  const providerID = beforeVariant.slice(0, slash)
  const id = beforeVariant.slice(slash + 1)
  if (!providerID || !id) return undefined
  return variant ? { providerID, id, variant } : { providerID, id }
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

type NormalizedModelSetting =
  | { ok: true; strategy: Exclude<ModelStrategy, "specific">; model?: undefined }
  | { ok: true; strategy: "specific"; model: ModelRef }
  | { ok: false; error: string }

/**
 * Normalize plugin options. Both flat options and the nested Copilot settings shape are accepted:
 *
 * ```jsonc
 * {
 *   "enabled": true,
 *   "autoInvoke": true,
 *   "model": "complementary"
 * }
 * ```
 *
 * or
 *
 * ```jsonc
 * {
 *   "builtInAgents": { "rubberDuck": true, "rubberDuckAutoInvoke": true },
 *   "subagents": {
 *     "disabledSubagents": [],
 *     "agents": { "rubber-duck": { "model": "complementary", "autoInvoke": true } }
 *   }
 * }
 * ```
 */
export function normalizeConfig(options?: Record<string, any> | null): RubberDuckConfig {
  const opts: Record<string, any> = options && typeof options === "object" ? options : {}
  const builtInAgents: Record<string, any> =
    opts.builtInAgents && typeof opts.builtInAgents === "object" ? opts.builtInAgents : {}
  const subagents: Record<string, any> =
    opts.subagents && typeof opts.subagents === "object" ? opts.subagents : {}

  const enabled = asBoolean(opts.enabled) ?? asBoolean(builtInAgents.rubberDuck) ?? DEFAULT_CONFIG.enabled

  // Copilot has both a global auto-invoke default and a per-subagent override.
  // An explicit flat option is a shorthand that wins over both.
  const configuredAgent = subagents.agents?.[RUBBER_DUCK_AGENT_ID]
  const agentOptions: Record<string, any> =
    configuredAgent && typeof configuredAgent === "object" ? configuredAgent : {}
  const autoInvoke =
    asBoolean(opts.autoInvoke) ??
    asBoolean(agentOptions.autoInvoke) ??
    asBoolean(builtInAgents.rubberDuckAutoInvoke) ??
    DEFAULT_CONFIG.autoInvoke

  const disabledList: unknown[] = Array.isArray(subagents.disabledSubagents)
    ? subagents.disabledSubagents
    : Array.isArray(opts.disabledSubagents)
      ? opts.disabledSubagents
      : []
  const subagentDisabled =
    opts.disabled === true ||
    disabledList.some((entry) => typeof entry === "string" && entry === RUBBER_DUCK_AGENT_ID)

  let rawModel: unknown
  if (opts.model !== undefined) {
    rawModel = opts.model
  } else if (opts.modelStrategy !== undefined) {
    rawModel = opts.modelStrategy === "specific" ? { strategy: "specific" } : opts.modelStrategy
  } else {
    rawModel = agentOptions.model
  }

  const normalizedModel = normalizeModelSetting(rawModel)
  if (!normalizedModel.ok) {
    throw new Error(`Invalid rubber-duck model option: ${normalizedModel.error}`)
  }

  return {
    enabled,
    subagentDisabled,
    autoInvoke,
    modelStrategy: normalizedModel.strategy,
    model: normalizedModel.model,
  }
}

function normalizeModelSetting(rawModel: unknown): NormalizedModelSetting {
  if (rawModel === undefined || rawModel === null) {
    return { ok: true, strategy: DEFAULT_CONFIG.modelStrategy as Exclude<ModelStrategy, "specific"> }
  }
  if (typeof rawModel === "string") {
    const trimmed = rawModel.trim()
    if (trimmed.length === 0 || trimmed === "default" || trimmed === "complementary") {
      return { ok: true, strategy: "complementary" }
    }
    if (trimmed === "inherit") return { ok: true, strategy: "inherit" }
    const parsed = parseModelRef(trimmed)
    if (parsed) return { ok: true, strategy: "specific", model: parsed }
    return {
      ok: false,
      error: `expected "complementary", "inherit", "default", or "provider/model[#variant]", got ${JSON.stringify(rawModel)}`,
    }
  }
  if (typeof rawModel === "object") {
    const record = rawModel as Record<string, unknown>
    if (typeof record.strategy === "string") {
      const strategy = record.strategy.trim()
      if (strategy === "complementary" || strategy === "default") {
        return { ok: true, strategy: "complementary" }
      }
      if (strategy === "inherit") return { ok: true, strategy: "inherit" }
      if (strategy === "specific") {
        const parsed = parseModelRef(record.model ?? record)
        return parsed
          ? { ok: true, strategy: "specific", model: parsed }
          : { ok: false, error: 'strategy "specific" requires a provider/model model reference' }
      }
      return { ok: false, error: `unknown model strategy ${JSON.stringify(record.strategy)}` }
    }
    const parsed = parseModelRef(record)
    if (parsed) return { ok: true, strategy: "specific", model: parsed }
    return { ok: false, error: "expected a model reference with providerID and id" }
  }
  return { ok: false, error: `unsupported value ${JSON.stringify(rawModel)}` }
}

/** Format a model ref for OpenCode's `subagent` tool `model` parameter. */
export function formatModelRef(model: ModelRef | undefined): string | undefined {
  if (!model) return undefined
  const base = `${model.providerID}/${model.id}`
  return model.variant ? `${base}#${model.variant}` : base
}
