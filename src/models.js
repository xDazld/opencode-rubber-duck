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

export const CRITIC_FAMILIES = Object.freeze(["gpt", "claude"])

/**
 * @param {unknown} value
 * @returns {any[]}
 */
export function normalizeModelList(value) {
  if (Array.isArray(value)) return value
  if (value && typeof value === "object") {
    const record = /** @type {Record<string, any>} */ (value)
    if (Array.isArray(record.data)) return record.data
    if (Array.isArray(record.models)) return record.models
  }
  return []
}

/**
 * @param {unknown} value
 * @returns {any | undefined}
 */
export function unwrapModel(value) {
  if (!value || typeof value !== "object") return undefined
  const record = /** @type {Record<string, any>} */ (value)
  if (record.data !== undefined) {
    return record.data && typeof record.data === "object" ? record.data : undefined
  }
  return record
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function familyFromText(value) {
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

/**
 * Classify a model into a coarse family for complementary selection.
 *
 * @param {any} model
 * @returns {string}
 */
export function classifyModelFamily(model) {
  if (!model || typeof model !== "object") return "unknown"
  for (const field of ["family", "name", "id", "modelID"]) {
    const family = familyFromText(model[field])
    if (family) return family
  }
  const providerFamily = familyFromText(model.providerID)
  if (providerFamily) return providerFamily
  if (typeof model.family === "string" && model.family.trim().length > 0) {
    return model.family.trim().toLowerCase()
  }
  return "unknown"
}

/**
 * @param {string} family
 * @returns {string[]}
 */
export function complementaryFamilies(family) {
  if (family === "gpt") return ["claude"]
  if (family === "claude") return ["gpt"]
  return [...CRITIC_FAMILIES]
}

/**
 * @param {any} model
 */
export function isCriticModel(model) {
  return CRITIC_FAMILIES.includes(classifyModelFamily(model))
}

/**
 * @param {any} model
 */
export function isUsableModel(model) {
  if (!model || typeof model !== "object") return false
  if (model.enabled === false) return false
  if (model.type !== undefined && model.type !== "chat") return false
  if (model.capabilities && model.capabilities.tools === false) return false
  return typeof model.providerID === "string" && typeof (model.id ?? model.modelID) === "string"
}

/**
 * @param {any} model
 * @returns {string | undefined}
 */
export function modelKey(model) {
  if (!model || typeof model !== "object") return undefined
  const id = model.id ?? model.modelID
  if (typeof model.providerID !== "string" || typeof id !== "string") return undefined
  return `${model.providerID}/${id}`
}

/**
 * Resolve a session model ref (providerID + id) to its catalog entry when possible.
 *
 * @param {any} sessionModel
 * @param {readonly any[]} models
 */
export function findModelInfo(sessionModel, models) {
  if (!sessionModel || typeof sessionModel !== "object") return undefined
  if (Array.isArray(sessionModel.cost) || typeof sessionModel.family === "string") return sessionModel
  const id = sessionModel.id ?? sessionModel.modelID
  if (!id) return undefined
  return (
    models.find(
      (model) =>
        model &&
        model.providerID === sessionModel.providerID &&
        (model.id === id || model.modelID === id),
    ) ?? undefined
  )
}

/**
 * @param {any} model
 * @returns {number | undefined}
 */
export function referenceCost(model) {
  if (!model || !Array.isArray(model.cost) || model.cost.length === 0) return undefined
  let cheapest = Infinity
  for (const tier of model.cost) {
    if (!tier || typeof tier !== "object") continue
    const input = typeof tier.input === "number" ? tier.input : 0
    const output = typeof tier.output === "number" ? tier.output : 0
    const value = input + output
    if (Number.isFinite(value) && value < cheapest) cheapest = value
  }
  return Number.isFinite(cheapest) ? cheapest : undefined
}

/**
 * @param {any} model
 */
function statusRank(model) {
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
 * @param {any} sessionModel A Model.Ref or Model.Info-like object.
 * @param {unknown} modelCatalog An array of Model.Info or the API `{ data: Model.Info[] }` response.
 * @returns {any | undefined}
 */
export function selectComplementaryModel(sessionModel, modelCatalog) {
  const models = normalizeModelList(modelCatalog)
  if (!sessionModel || models.length === 0) return undefined
  const parent = findModelInfo(sessionModel, models) ?? sessionModel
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
      targetFamilies.indexOf(classifyModelFamily(left)) - targetFamilies.indexOf(classifyModelFamily(right))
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

/**
 * Whether a model can act as a critic for a session model.
 *
 * @param {any} sessionModel
 * @param {unknown} modelCatalog
 */
export function hasComplementaryCritic(sessionModel, modelCatalog) {
  return selectComplementaryModel(sessionModel, modelCatalog) !== undefined
}
