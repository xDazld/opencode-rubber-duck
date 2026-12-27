import assert from "node:assert/strict"
import { test } from "bun:test"

import {
  classifyModelFamily,
  complementaryFamilies,
  findModelInfo,
  hasComplementaryCritic,
  isCriticModel,
  normalizeModelList,
  selectComplementaryModel,
} from "../src/models"

function model(providerID: string, id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    modelID: id,
    providerID,
    name: id,
    type: "chat",
    enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: [{ input: 1, output: 3 }],
    status: "active",
    time: { released: 100 },
    ...overrides,
  }
}

const PROVIDER = "opencode-go"

const catalog = [
  model(PROVIDER, "gpt-6.1-sol", {
    family: "gpt",
    cost: [{ input: 2, output: 8 }],
    time: { released: 300 },
  }),
  model(PROVIDER, "gpt-6-luna", {
    family: "gpt",
    cost: [{ input: 0.2, output: 0.8 }],
    time: { released: 200 },
  }),
  model(PROVIDER, "claude-opus-4.7", {
    family: "claude",
    cost: [{ input: 15, output: 60 }],
    time: { released: 400 },
  }),
  model(PROVIDER, "claude-sonnet-5-5", {
    family: "claude",
    cost: [{ input: 3, output: 12 }],
    time: { released: 350 },
  }),
  model(PROVIDER, "gemini-3-pro", {
    family: "gemini",
    cost: [{ input: 1, output: 4 }],
    time: { released: 250 },
  }),
  model(PROVIDER, "grok-5", {
    family: "grok",
    cost: [{ input: 1, output: 4 }],
    time: { released: 260 },
  }),
  model("other-provider", "claude-other", {
    family: "claude",
    cost: [{ input: 2, output: 8 }],
    time: { released: 999 },
  }),
]

test("classifyModelFamily recognizes GPT, Claude, and other families", () => {
  assert.equal(classifyModelFamily({ providerID: "openai", id: "gpt-6.1-sol" }), "gpt")
  assert.equal(classifyModelFamily({ providerID: "openai", id: "o4-mini" }), "gpt")
  assert.equal(classifyModelFamily({ providerID: "anthropic", id: "claude-sonnet-5-5" }), "claude")
  assert.equal(classifyModelFamily({ providerID: "google", id: "gemini-3-pro" }), "gemini")
  assert.equal(classifyModelFamily({ providerID: "xai", id: "grok-5" }), "grok")
  assert.equal(classifyModelFamily({ providerID: PROVIDER, id: "subq-savant-1.5" }), "unknown")
  assert.equal(classifyModelFamily({ providerID: "acme", id: "mystery", family: "custom" }), "custom")
  assert.equal(classifyModelFamily(undefined), "unknown")
})

test("isCriticModel only accepts GPT and Claude families", () => {
  assert.equal(isCriticModel({ providerID: "openai", id: "gpt-6.1-sol" }), true)
  assert.equal(isCriticModel({ providerID: "anthropic", id: "claude-opus-4.7" }), true)
  assert.equal(isCriticModel({ providerID: "google", id: "gemini-3-pro" }), false)
})

test("complementaryFamilies picks the opposite family, or GPT/Claude for other families", () => {
  assert.deepEqual(complementaryFamilies("gpt"), ["claude"])
  assert.deepEqual(complementaryFamilies("claude"), ["gpt"])
  assert.deepEqual(complementaryFamilies("gemini"), ["gpt", "claude"])
  assert.deepEqual(complementaryFamilies("unknown"), ["gpt", "claude"])
})

test("normalizeModelList unwraps API response shapes", () => {
  assert.deepEqual(normalizeModelList(catalog), catalog)
  assert.deepEqual(normalizeModelList({ location: {}, data: catalog }), catalog)
  assert.deepEqual(normalizeModelList({ models: catalog }), catalog)
  assert.deepEqual(normalizeModelList(undefined), [])
})

test("findModelInfo resolves a session model ref from the catalog", () => {
  const ref = { providerID: PROVIDER, id: "claude-sonnet-5-5" }
  assert.equal(findModelInfo(ref, catalog)!.name, "claude-sonnet-5-5")
  assert.equal(findModelInfo({ providerID: "missing", id: "nope" }, catalog), undefined)
  assert.equal(findModelInfo(catalog[0], catalog), catalog[0])
})

test("selectComplementaryModel pairs GPT sessions with Claude and Claude sessions with GPT", () => {
  const gptSession = { providerID: PROVIDER, id: "gpt-6.1-sol" }
  const claude = selectComplementaryModel(gptSession, catalog)
  assert.ok(claude)
  assert.equal(claude.providerID, PROVIDER)
  assert.equal(claude.id, "claude-sonnet-5-5")

  const claudeSession = { providerID: PROVIDER, id: "claude-sonnet-5-5" }
  const gpt = selectComplementaryModel(claudeSession, catalog)
  assert.ok(gpt)
  assert.equal(gpt.providerID, PROVIDER)
  assert.equal(gpt.id, "gpt-6.1-sol")
})

test("selectComplementaryModel gives other families a GPT or Claude critic and never the same family", () => {
  const critic = selectComplementaryModel({ providerID: PROVIDER, id: "gemini-3-pro" }, catalog)
  assert.ok(critic)
  assert.equal(critic.providerID, PROVIDER)
  assert.equal(critic.family, "gpt")
  assert.notEqual(critic.family, "gemini")
})

test("selectComplementaryModel picks the critic from the session model's own provider", () => {
  const session = { providerID: PROVIDER, id: "gpt-6.1-sol" }
  const critic = selectComplementaryModel(session, catalog)
  assert.ok(critic)
  assert.equal(critic.providerID, PROVIDER)
  assert.equal(critic.id, "claude-sonnet-5-5")
})

test("selectComplementaryModel ignores a better-ranked critic from another provider", () => {
  const session = { providerID: PROVIDER, id: "gpt-6.1-sol" }
  const models = [
    model("other-provider", "claude-perfect-match", {
      family: "claude",
      cost: [{ input: 2, output: 8 }],
      time: { released: 9999 },
    }),
    model(PROVIDER, "claude-own-provider", {
      family: "claude",
      cost: [{ input: 100, output: 100 }],
      time: { released: 1 },
    }),
  ]
  const critic = selectComplementaryModel(session, models)
  assert.ok(critic)
  assert.equal(critic.providerID, PROVIDER)
  assert.equal(critic.id, "claude-own-provider")
})

test("selectComplementaryModel returns undefined when only another provider has a critic", () => {
  const session = { providerID: PROVIDER, id: "gpt-6.1-sol" }
  const models = [
    model("other-provider", "claude-other", {
      family: "claude",
      cost: [{ input: 2, output: 8 }],
      time: { released: 400 },
    }),
  ]
  assert.equal(selectComplementaryModel(session, models), undefined)
  assert.equal(hasComplementaryCritic(session, models), false)
})

test("selectComplementaryModel prefers a similarly priced critic", () => {
  const session = model(PROVIDER, "gpt-cheap", {
    family: "gpt",
    cost: [{ input: 0.2, output: 0.4 }],
  })
  const critic = selectComplementaryModel(session, catalog)
  assert.ok(critic)
  assert.equal(critic.id, "claude-sonnet-5-5")
})

test("selectComplementaryModel skips disabled, non-chat, and tool-less models", () => {
  const session = { providerID: PROVIDER, id: "gpt-6.1-sol" }
  const models = [
    model(PROVIDER, "claude-disabled", {
      family: "claude",
      enabled: false,
      time: { released: 999 },
    }),
    model(PROVIDER, "claude-image", { family: "claude", type: "image", time: { released: 998 } }),
    model(PROVIDER, "claude-no-tools", {
      family: "claude",
      capabilities: { tools: false },
      time: { released: 997 },
    }),
    model(PROVIDER, "claude-good", { family: "claude", time: { released: 1 } }),
  ]
  assert.equal(selectComplementaryModel(session, models)!.id, "claude-good")
})

test("selectComplementaryModel prefers active models over deprecated ones of the same price", () => {
  const session = { providerID: PROVIDER, id: "gpt-6.1-sol" }
  const models = [
    model(PROVIDER, "claude-deprecated", {
      family: "claude",
      status: "deprecated",
      cost: [{ input: 2, output: 8 }],
    }),
    model(PROVIDER, "claude-active", {
      family: "claude",
      status: "active",
      cost: [{ input: 2, output: 8 }],
    }),
  ]
  assert.equal(selectComplementaryModel(session, models)!.id, "claude-active")
})

test("selectComplementaryModel returns undefined when no critic family is available", () => {
  const models = [model(PROVIDER, "gemini-3-pro", { family: "gemini" })]
  assert.equal(selectComplementaryModel({ providerID: PROVIDER, id: "gpt-6.1-sol" }, models), undefined)
  assert.equal(hasComplementaryCritic({ providerID: PROVIDER, id: "gpt-6.1-sol" }, models), false)
  assert.equal(hasComplementaryCritic({ providerID: PROVIDER, id: "gpt-6.1-sol" }, catalog), true)
})

test("selectComplementaryModel accepts the API { data } wrapper", () => {
  const critic = selectComplementaryModel(
    { providerID: PROVIDER, id: "claude-sonnet-5-5" },
    { location: {}, data: catalog },
  )
  assert.ok(critic)
  assert.equal(critic.providerID, PROVIDER)
  assert.equal(critic.id, "gpt-6.1-sol")
})
