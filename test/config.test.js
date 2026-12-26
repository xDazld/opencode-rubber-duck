import assert from "node:assert/strict"
import test from "node:test"

import { formatModelRef, normalizeConfig, parseModelRef } from "../src/config.js"
import { RUBBER_DUCK_AGENT_ID } from "../src/constants.js"

test("parseModelRef supports provider/model and provider/model#variant", () => {
  assert.deepEqual(parseModelRef("anthropic/claude-sonnet-5-5"), {
    providerID: "anthropic",
    id: "claude-sonnet-5-5",
  })
  assert.deepEqual(parseModelRef("openrouter/anthropic/claude-sonnet-5-5#high"), {
    providerID: "openrouter",
    id: "anthropic/claude-sonnet-5-5",
    variant: "high",
  })
  assert.deepEqual(parseModelRef({ providerID: "openai", id: "gpt-6.1-sol", variant: "low" }), {
    providerID: "openai",
    id: "gpt-6.1-sol",
    variant: "low",
  })
  assert.equal(parseModelRef("not-a-model"), undefined)
  assert.equal(parseModelRef("anthropic/"), undefined)
  assert.equal(parseModelRef(""), undefined)
  assert.equal(parseModelRef(undefined), undefined)
})

test("formatModelRef renders what the subagent tool accepts", () => {
  assert.equal(formatModelRef({ providerID: "openai", id: "gpt-6.1-sol" }), "openai/gpt-6.1-sol")
  assert.equal(
    formatModelRef({ providerID: "anthropic", id: "claude-sonnet-5-5", variant: "high" }),
    "anthropic/claude-sonnet-5-5#high",
  )
  assert.equal(formatModelRef(undefined), undefined)
})

test("normalizeConfig matches Copilot defaults", () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.enabled, true)
  assert.equal(config.subagentDisabled, false)
  assert.equal(config.autoInvoke, true)
  assert.equal(config.modelStrategy, "complementary")
  assert.equal(config.model, undefined)
})

test("normalizeConfig accepts Copilot's nested settings shape", () => {
  const config = normalizeConfig({
    builtInAgents: { rubberDuck: false, rubberDuckAutoInvoke: true },
    subagents: {
      disabledSubagents: [RUBBER_DUCK_AGENT_ID],
      agents: {
        [RUBBER_DUCK_AGENT_ID]: { model: "inherit", autoInvoke: false },
      },
    },
  })
  assert.equal(config.enabled, false)
  assert.equal(config.subagentDisabled, true)
  assert.equal(config.autoInvoke, false)
  assert.equal(config.modelStrategy, "inherit")
})

test("normalizeConfig falls back to builtInAgents.rubberDuckAutoInvoke", () => {
  const config = normalizeConfig({
    builtInAgents: { rubberDuckAutoInvoke: true },
  })
  assert.equal(config.autoInvoke, true)
})

test("normalizeConfig flat options override nested options", () => {
  const config = normalizeConfig({
    enabled: true,
    autoInvoke: true,
    model: "openai/gpt-6.1-sol#high",
    builtInAgents: { rubberDuck: false, rubberDuckAutoInvoke: false },
    subagents: {
      disabledSubagents: [RUBBER_DUCK_AGENT_ID],
      agents: { [RUBBER_DUCK_AGENT_ID]: { model: "inherit", autoInvoke: false } },
    },
  })
  assert.equal(config.enabled, true)
  assert.equal(config.autoInvoke, true)
  assert.equal(config.subagentDisabled, true)
  assert.equal(config.modelStrategy, "specific")
  assert.deepEqual(config.model, { providerID: "openai", id: "gpt-6.1-sol", variant: "high" })
})

test("normalizeConfig treats default and complementary as the complementary strategy", () => {
  assert.equal(normalizeConfig({ model: "default" }).modelStrategy, "complementary")
  assert.equal(normalizeConfig({ model: "complementary" }).modelStrategy, "complementary")
  assert.equal(
    normalizeConfig({ subagents: { agents: { [RUBBER_DUCK_AGENT_ID]: { model: "default" } } } }).modelStrategy,
    "complementary",
  )
})

test("normalizeConfig accepts the expanded specific strategy object", () => {
  const config = normalizeConfig({
    modelStrategy: "specific",
    model: { providerID: "anthropic", id: "claude-opus-4.7" },
  })
  assert.equal(config.modelStrategy, "specific")
  assert.deepEqual(config.model, { providerID: "anthropic", id: "claude-opus-4.7" })
})

test("normalizeConfig rejects invalid model values", () => {
  assert.throws(() => normalizeConfig({ model: "just-a-model-name" }), /Invalid rubber-duck model option/)
  assert.throws(() => normalizeConfig({ model: 42 }), /Invalid rubber-duck model option/)
  assert.throws(
    () => normalizeConfig({ model: { strategy: "specific" } }),
    /Invalid rubber-duck model option/,
  )
})
