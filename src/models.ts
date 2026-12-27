import type { ModelLike } from "./types"

/**
 * Model-family classification and complementary-model selection.
 *
 * Copilot's rubber-duck uses a "complementary" critic model from a different
 * model family than the session model (GPT sessions get Claude, Claude sessions
 * get GPT, and other families get a supported GPT or Claude critic). This port
 * selects the critic from the session model's own provider so the session's
 * provider credentials are used. Selection is deterministic and prefers a
 * similarly priced model when the catalog exposes prices.
 */

export const CRITIC_FAMILIES: readonly string[] = Object.freeze(["gpt", "claude"])

export function normalizeModelList(value: unknown): ModelLike[] {
  if (Array.isArray(value)) return value as ModelLike[]
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    if (Array.isArray(record.data)) return record.data as ModelLike[]
    if (Array.isArray(record.models)) return record.models as ModelLike[]
  }
  return []
}

export function unwrapModel(value: unknown): ModelLike | undefined {
  if (!value || typeof value !== "object") return undefined
  const record = value as Record<string, unknown>
  if (record.data !== undefined) {
    return record.data && typeof record.data === "object" ? (record.data as ModelLike) : undefined
  }
  return record as ModelLike
}

export function familyFromText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const text = value.trim().toLowerCase()
  if (text.length === 0) return undefined
  if (text.includes("claude") || text.includes("anthropic")) return "claude"
  if (
    text.includes("gpt") ||
    text.includes("openai") ||
    text.includes("chatgpt") ||
    text.includes("codex") ||
    /(^|[^a-z0-9])o[1-9]([^a-z0-9]|$)/.test(text)
  ) {
    return "gpt"
  }
  if (text.includes("gemini") || text.includes("gemma") || text.includes("google")) return "gemini"
  if (text.includes("grok") || text.includes("xai")) return "grok"
  if (text.includes("mistral") || text.includes("mixtral") || text.includes("codestral")) return "mistral"
  if (text.includes("llama") || text.includes("meta-llama")) return "llama"
  if (text.includes("deepseek")) return "deepseek"
  if (text.includes("qwen")) return "qwen"
  return undefined
}

/** Classify a model into a coarse family for complementary selection. */
export function classifyModelFamily(model: unknown): string {
  if (!model || typeof model !== "object") return "unknown"
  const candidate = model as ModelLike
  for (const field of ["family", "name", "id", "modelID"] as const) {
    const family = familyFromText(candidate[field])
    if (family) return family
  }
  const providerFamily = familyFromText(candidate.providerID)
  if (providerFamily) return providerFamily
  if (typeof candidate.family === "string" && candidate.family.trim().length > 0) {
    return candidate.family.trim().toLowerCase()
  }
  return "unknown"
}

export function complementaryFamilies(family: string): string[] {
  if (family === "gpt") return ["claude"]
  if (family === "claude") return ["gpt"]
  return [...CRITIC_FAMILIES]
}

export function isCriticModel(model: unknown): boolean {
  return CRITIC_FAMILIES.includes(classifyModelFamily(model))
}

export function isUsableModel(model: unknown): model is ModelLike {
  if (!model || typeof model !== "object") return false
  const candidate = model as ModelLike
  if (candidate.enabled === false) return false
  if (candidate.type !== undefined && candidate.type !== "chat") return false
  if (candidate.capabilities && candidate.capabilities.tools === false) return false
  return (
    typeof candidate.providerID === "string" &&
    typeof (candidate.id ?? candidate.modelID) === "string"
  )
}

export function modelKey(model: unknown): string | undefined {
  if (!model || typeof model !== "object") return undefined
  const candidate = model as ModelLike
  const id = candidate.id ?? candidate.modelID
  if (typeof candidate.providerID !== "string" || typeof id !== "string") return undefined
  return `${candidate.providerID}/${id}`
}

/** Resolve a session model ref (providerID + id) to its catalog entry when possible. */
export function findModelInfo(
  sessionModel: unknown,
  models: readonly ModelLike[],
): ModelLike | undefined {
  if (!sessionModel || typeof sessionModel !== "object") return undefined
  const candidate = sessionModel as ModelLike
  if (Array.isArray(candidate.cost) || typeof candidate.family === "string") return candidate
  const id = candidate.id ?? candidate.modelID
  if (!id) return undefined
  return (
    models.find(
      (model) =>
        !!model &&
        model.providerID === candidate.providerID &&
        (model.id === id || model.modelID === id),
    ) ?? undefined
  )
}

export function referenceCost(model: unknown): number | undefined {
  if (!model || typeof model !== "object") return undefined
  const candidate = model as ModelLike
  if (!Array.isArray(candidate.cost) || candidate.cost.length === 0) return undefined
  let cheapest = Infinity
  for (const tier of candidate.cost) {
    if (!tier || typeof tier !== "object") continue
    const input = typeof tier.input === "number" ? tier.input : 0
    const output = typeof tier.output === "number" ? tier.output : 0
    const value = input + output
    if (Number.isFinite(value) && value < cheapest) cheapest = value
  }
  return Number.isFinite(cheapest) ? cheapest : undefined
}

function statusRank(model: ModelLike): number {
  switch (model.status) {
    case "active":
      return 0
    case "beta":
      return 1
    case "alpha":
      return 2
    case "deprecated":
      return 3
    default:
      return 0
  }
}

/**
 * Pick the complementary critic model for a session model.
 *
 * @param sessionModel A Model.Ref or Model.Info-like object.
 * @param modelCatalog An array of Model.Info or the API `{ data: Model.Info[] }` response.
 */
export function selectComplementaryModel(
  sessionModel: unknown,
  modelCatalog: unknown,
): ModelLike | undefined {
  const models = normalizeModelList(modelCatalog)
  if (!sessionModel || typeof sessionModel !== "object" || models.length === 0) return undefined
  const parent = findModelInfo(sessionModel, models) ?? (sessionModel as ModelLike)
  const parentFamily = classifyModelFamily(parent)
  const targetFamilies = complementaryFamilies(parentFamily)
  const parentKey = modelKey(parent)

  const parentProviderID = typeof parent.providerID === "string" ? parent.providerID : undefined
  const candidates = models.filter((model) => {
    if (!isUsableModel(model)) return false
    if (parentProviderID && model.providerID !== parentProviderID) return false
    const family = classifyModelFamily(model)
    if (!targetFamilies.includes(family)) return false
    if (parentKey && modelKey(model) === parentKey) return false
    return true
  })
  if (candidates.length === 0) return undefined

  const parentCost = referenceCost(parent)
  const ranked = [...candidates].sort((left, right) => {
    const familyOrder =
      targetFamilies.indexOf(classifyModelFamily(left)) -
      targetFamilies.indexOf(classifyModelFamily(right))
    if (familyOrder !== 0) return familyOrder

    const statusOrder = statusRank(left) - statusRank(right)
    if (statusOrder !== 0) return statusOrder

    const leftCost = referenceCost(left)
    const rightCost = referenceCost(right)
    if (parentCost !== undefined) {
      const leftDistance = leftCost === undefined ? Infinity : Math.abs(leftCost - parentCost)
      const rightDistance = rightCost === undefined ? Infinity : Math.abs(rightCost - parentCost)
      if (leftDistance !== rightDistance) return leftDistance - rightDistance
    } else {
      const leftPrice = leftCost ?? Infinity
      const rightPrice = rightCost ?? Infinity
      if (leftPrice !== rightPrice) return leftPrice - rightPrice
    }

    const leftReleased = left.time?.released ?? 0
    const rightReleased = right.time?.released ?? 0
    if (leftReleased !== rightReleased) return rightReleased - leftReleased

    return `${modelKey(left)}`.localeCompare(`${modelKey(right)}`)
  })
  return ranked[0]
}

/** Whether a model can act as a critic for a session model. */
export function hasComplementaryCritic(sessionModel: unknown, modelCatalog: unknown): boolean {
  return selectComplementaryModel(sessionModel, modelCatalog) !== undefined
}
