import assert from "node:assert/strict"
import test from "node:test"

import {
  COLLABORATING_WITH_RUBBER_DUCK_AUTO,
  COLLABORATING_WITH_RUBBER_DUCK_SELECTIVE,
  MESSAGES,
  RUBBER_DUCK_AGENT_ID,
  RUBBER_DUCK_COMMAND_PROMPT,
  RUBBER_DUCK_PROMPT,
  RUBBER_DUCK_REVIEW_GUIDANCE_AUTO,
  RUBBER_DUCK_REVIEW_GUIDANCE_SELECTIVE,
} from "../src/constants.js"
import { setupRubberDuck } from "../src/rubber-duck.js"

function model(providerID, id, overrides = {}) {
  return {
    id,
    modelID: id,
    providerID,
    name: id,
    type: "chat",
    enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    cost: [{ input: 2, output: 8 }],
    status: "active",
    time: { released: 100 },
    ...overrides,
  }
}

const PROVIDER = "opencode-go"
const GPT = model(PROVIDER, "gpt-6.1-sol", { family: "gpt" })
const CLAUDE = model(PROVIDER, "claude-sonnet-5-5", {
  family: "claude",
  cost: [{ input: 3, output: 12 }],
})
const GEMINI = model(PROVIDER, "gemini-3-pro", { family: "gemini" })
const DEFAULT_MODELS = [GPT, CLAUDE, GEMINI]

function createMockContext(options, { sessions, models = DEFAULT_MODELS, defaultModel = GPT } = {}) {
  const calls = {
    agents: new Map(),
    commands: new Map(),
    sessionHooks: new Map(),
    toolHooks: new Map(),
    prompts: [],
    transforms: [],
  }
  const sessionMap = sessions ?? {
    main: { id: "main", model: { providerID: PROVIDER, id: "gpt-6.1-sol" } },
    child: {
      id: "child",
      parentID: "main",
      model: { providerID: PROVIDER, id: "gpt-6.1-sol" },
    },
  }

  const ctx = {
    options,
    agent: {
      transform: async (callback) => {
        calls.transforms.push("agent")
        const map = new Map()
        const editor = {
          list: () => [...map.values()],
          get: (id) => map.get(id),
          default: () => {},
          update: (id, update) => {
            let agent = map.get(id)
            if (!agent) {
              agent = {
                id,
                name: id,
                mode: "primary",
                hidden: false,
                permissions: [],
                request: { settings: {}, headers: {}, body: {} },
              }
            }
            update(agent)
            map.set(id, agent)
          },
          remove: (id) => map.delete(id),
        }
        callback(editor)
        calls.agents = map
        return { dispose: async () => {} }
      },
    },
    command: {
      list: async () => ({ location: {}, data: [...calls.commands.values()] }),
      transform: async (callback) => {
        calls.transforms.push("command")
        callback({
          add: (definition) => calls.commands.set(definition.name, definition),
        })
        return { dispose: async () => {} }
      },
      reload: async () => {},
    },
    session: {
      get: async ({ sessionID }) => {
        if (!(sessionID in sessionMap)) throw new Error(`Session not found: ${sessionID}`)
        return sessionMap[sessionID]
      },
      prompt: async (input) => {
        calls.prompts.push(input)
        return { id: "message-1" }
      },
      hook: async (name, callback) => {
        calls.sessionHooks.set(name, callback)
        return { dispose: async () => {} }
      },
    },
    tool: {
      hook: async (name, callback) => {
        calls.toolHooks.set(name, callback)
        return { dispose: async () => {} }
      },
    },
    model: {
      list: async () => ({ location: {}, data: models }),
      default: async () => ({ location: {}, data: defaultModel ?? null }),
    },
  }

  return { ctx, calls, sessionMap }
}

test("registers the rubber-duck subagent with Copilot's prompt and description", async () => {
  const { ctx, calls } = createMockContext(undefined)
  await setupRubberDuck(ctx)

  const agent = calls.agents.get(RUBBER_DUCK_AGENT_ID)
  assert.ok(agent)
  assert.equal(agent.name, "Rubber Duck Agent")
  assert.equal(agent.mode, "subagent")
  assert.equal(agent.hidden, false)
  assert.equal(agent.system, RUBBER_DUCK_PROMPT)
  assert.match(agent.description, /^A constructive critic/)
  assert.match(agent.description, /Call this agent for any non-trivial task to get a second opinion/)
  assert.equal(agent.model, undefined)
})

test("registers a specific configured model on the agent", async () => {
  const { ctx, calls } = createMockContext({ model: "anthropic/claude-sonnet-5-5#high" })
  await setupRubberDuck(ctx)
  assert.deepEqual(calls.agents.get(RUBBER_DUCK_AGENT_ID).model, {
    providerID: "anthropic",
    id: "claude-sonnet-5-5",
    variant: "high",
  })
})

test("registers nothing when builtInAgents.rubberDuck is false", async () => {
  const { ctx, calls } = createMockContext({ builtInAgents: { rubberDuck: false } })
  await setupRubberDuck(ctx)
  assert.equal(calls.agents.size, 0)
  assert.equal(calls.commands.size, 0)
  assert.equal(calls.sessionHooks.size, 0)
  assert.equal(calls.toolHooks.size, 0)
})

test("disabledSubagents removes the agent and hooks but keeps /rubber-duck with Copilot's error", async () => {
  const { ctx, calls } = createMockContext({
    subagents: { disabledSubagents: [RUBBER_DUCK_AGENT_ID] },
  })
  await setupRubberDuck(ctx)

  assert.equal(calls.agents.size, 0)
  assert.equal(calls.commands.size, 1)
  assert.equal(calls.sessionHooks.size, 0)
  assert.equal(calls.toolHooks.size, 0)
  await assert.rejects(
    () => calls.commands.get("rubber-duck").execute({ sessionID: "main", prompt: { text: "" }, delivery: "steer" }),
    { message: MESSAGES.subagentDisabled },
  )
})

test("/rubber-duck injects the exact Copilot instruction and preserves delivery and attachments", async () => {
  const { ctx, calls } = createMockContext(undefined)
  await setupRubberDuck(ctx)
  const command = calls.commands.get("rubber-duck")
  assert.equal(command.description, "Get an independent critique of your current work from the rubber duck agent")

  await command.execute({
    sessionID: "main",
    prompt: { text: "", files: [{ uri: "file:///workspace/a.ts" }] },
    delivery: "queue",
  })

  assert.equal(calls.prompts.length, 1)
  assert.equal(calls.prompts[0].sessionID, "main")
  assert.equal(calls.prompts[0].delivery, "queue")
  assert.deepEqual(calls.prompts[0].files, [{ uri: "file:///workspace/a.ts" }])
  assert.equal(calls.prompts[0].text, RUBBER_DUCK_COMMAND_PROMPT)
  assert.match(calls.prompts[0].text, /Use the subagent tool with agent: "rubber-duck"/)
})

test("/rubber-duck appends additional instructions without flattening multiline input", async () => {
  const { ctx, calls } = createMockContext(undefined)
  await setupRubberDuck(ctx)
  const additional = "Focus on:\n  - concurrency\n  - error paths\n"
  await calls.commands
    .get("rubber-duck")
    .execute({ sessionID: "main", prompt: { text: additional }, delivery: "steer" })

  assert.equal(
    calls.prompts[0].text,
    `${RUBBER_DUCK_COMMAND_PROMPT}\n\nAdditional instructions: ${additional}`,
  )
})

test("/rubber-duck reports Copilot's availability errors", async () => {
  {
    const { ctx, calls } = createMockContext(undefined)
    await setupRubberDuck(ctx)
    await assert.rejects(
      () =>
        calls.commands
          .get("rubber-duck")
          .execute({ sessionID: "child", prompt: { text: "" }, delivery: "steer" }),
      { message: MESSAGES.subagentCannotStart },
    )
  }
  {
    const { ctx, calls } = createMockContext(undefined, { models: [] })
    await setupRubberDuck(ctx)
    await assert.rejects(
      () =>
        calls.commands
          .get("rubber-duck")
          .execute({ sessionID: "main", prompt: { text: "" }, delivery: "steer" }),
      { message: MESSAGES.catalogNotLoaded },
    )
  }
  {
    const { ctx, calls } = createMockContext(undefined, {
      models: [model("google", "gemini-3-pro", { family: "gemini" })],
    })
    await setupRubberDuck(ctx)
    await assert.rejects(
      () =>
        calls.commands
          .get("rubber-duck")
          .execute({ sessionID: "main", prompt: { text: "" }, delivery: "steer" }),
      { message: MESSAGES.noSupportedCritic },
    )
  }
})

test("/rubber-duck resolves the default model when the session has no model selected", async () => {
  const { ctx, calls } = createMockContext(undefined, {
    sessions: { main: { id: "main" } },
    defaultModel: GPT,
  })
  await setupRubberDuck(ctx)
  await calls.commands
    .get("rubber-duck")
    .execute({ sessionID: "main", prompt: { text: "" }, delivery: "steer" })
  assert.equal(calls.prompts.length, 1)
})

test("context hook injects proactive guidance by default", async () => {
  const { ctx, calls } = createMockContext(undefined)
  await setupRubberDuck(ctx)
  const event = { sessionID: "main", agent: "build", system: [] }
  await calls.sessionHooks.get("context")(event)

  assert.equal(event.system.length, 1)
  assert.equal(event.system[0].type, "text")
  assert.ok(event.system[0].text.includes(COLLABORATING_WITH_RUBBER_DUCK_AUTO))
  assert.ok(event.system[0].text.includes(RUBBER_DUCK_REVIEW_GUIDANCE_AUTO))
  assert.ok(event.system[0].text.includes("Don't skip the rubber-duck step"))
})

test("context hook injects selective guidance when autoInvoke is off", async () => {
  const { ctx, calls } = createMockContext({ autoInvoke: false })
  await setupRubberDuck(ctx)
  const event = { sessionID: "main", agent: "build", system: [] }
  await calls.sessionHooks.get("context")(event)

  assert.equal(event.system.length, 1)
  assert.ok(event.system[0].text.includes(COLLABORATING_WITH_RUBBER_DUCK_SELECTIVE))
  assert.ok(event.system[0].text.includes(RUBBER_DUCK_REVIEW_GUIDANCE_SELECTIVE))
  assert.ok(event.system[0].text.includes("WHEN TO SKIP IT"))
})

test("context hook skips subagents, the rubber-duck itself, unavailable critics, and duplicates", async () => {
  {
    const { ctx, calls } = createMockContext(undefined)
    await setupRubberDuck(ctx)
    const event = { sessionID: "child", agent: "explore", system: [] }
    await calls.sessionHooks.get("context")(event)
    assert.equal(event.system.length, 0)
  }
  {
    const { ctx, calls } = createMockContext(undefined)
    await setupRubberDuck(ctx)
    const event = { sessionID: "main", agent: RUBBER_DUCK_AGENT_ID, system: [] }
    await calls.sessionHooks.get("context")(event)
    assert.equal(event.system.length, 0)
  }
  {
    const { ctx, calls } = createMockContext(undefined, {
      models: [model("google", "gemini-3-pro", { family: "gemini" })],
    })
    await setupRubberDuck(ctx)
    const event = { sessionID: "main", agent: "build", system: [] }
    await calls.sessionHooks.get("context")(event)
    assert.equal(event.system.length, 0)
  }
  {
    const { ctx, calls } = createMockContext(undefined)
    await setupRubberDuck(ctx)
    const existing = {
      sessionID: "main",
      agent: "build",
      system: [{ type: "text", text: "<collaborating_with_rubber_duck>already there</collaborating_with_rubber_duck>" }],
    }
    await calls.sessionHooks.get("context")(existing)
    assert.equal(existing.system.length, 1)
  }
})

test("subagent tool hook selects an opposite-family critic model", async () => {
  const { ctx, calls } = createMockContext(undefined)
  await setupRubberDuck(ctx)
  const input = { agent: RUBBER_DUCK_AGENT_ID, description: "Review plan", prompt: "Review this plan" }
  await calls.toolHooks.get("execute.before")({
    tool: "subagent",
    sessionID: "main",
    input,
  })
  assert.equal(input.model, "opencode-go/claude-sonnet-5-5")
})

test("subagent tool hook honors an explicit model and ignores other agents and tools", async () => {
  const { ctx, calls } = createMockContext(undefined)
  await setupRubberDuck(ctx)

  const explicit = { agent: RUBBER_DUCK_AGENT_ID, prompt: "x", model: "openai/gpt-6-luna" }
  await calls.toolHooks.get("execute.before")({ tool: "subagent", sessionID: "main", input: explicit })
  assert.equal(explicit.model, "openai/gpt-6-luna")

  const otherAgent = { agent: "explore", prompt: "x" }
  await calls.toolHooks.get("execute.before")({ tool: "subagent", sessionID: "main", input: otherAgent })
  assert.equal(otherAgent.model, undefined)

  const otherTool = { agent: RUBBER_DUCK_AGENT_ID, prompt: "x" }
  await calls.toolHooks.get("execute.before")({ tool: "read", sessionID: "main", input: otherTool })
  assert.equal(otherTool.model, undefined)
})

test("subagent tool hook uses Copilot's legacy task/agent_type shape too", async () => {
  const { ctx, calls } = createMockContext(undefined)
  await setupRubberDuck(ctx)
  const input = { agent_type: RUBBER_DUCK_AGENT_ID, prompt: "x" }
  await calls.toolHooks.get("execute.before")({ tool: "task", sessionID: "main", input })
  assert.equal(input.model, "opencode-go/claude-sonnet-5-5")
})

test("subagent tool hook applies specific and inherit model strategies", async () => {
  {
    const { ctx, calls } = createMockContext({ model: "anthropic/claude-opus-4.7" })
    await setupRubberDuck(ctx)
    const input = { agent: RUBBER_DUCK_AGENT_ID, prompt: "x" }
    await calls.toolHooks.get("execute.before")({ tool: "subagent", sessionID: "main", input })
    assert.equal(input.model, "anthropic/claude-opus-4.7")
  }
  {
    const { ctx, calls } = createMockContext({ model: "inherit" })
    await setupRubberDuck(ctx)
    const input = { agent: RUBBER_DUCK_AGENT_ID, prompt: "x" }
    await calls.toolHooks.get("execute.before")({ tool: "subagent", sessionID: "main", input })
    assert.equal(input.model, undefined)
  }
})

test("subagent tool hook reports catalog and critic errors", async () => {
  {
    const { ctx, calls } = createMockContext(undefined, { models: [] })
    await setupRubberDuck(ctx)
    await assert.rejects(
      () =>
        calls.toolHooks.get("execute.before")({
          tool: "subagent",
          sessionID: "main",
          input: { agent: RUBBER_DUCK_AGENT_ID, prompt: "x" },
        }),
      { message: MESSAGES.catalogNotLoaded },
    )
  }
  {
    const { ctx, calls } = createMockContext(undefined, {
      models: [model("google", "gemini-3-pro", { family: "gemini" })],
    })
    await setupRubberDuck(ctx)
    await assert.rejects(
      () =>
        calls.toolHooks.get("execute.before")({
          tool: "subagent",
          sessionID: "main",
          input: { agent: RUBBER_DUCK_AGENT_ID, prompt: "x" },
        }),
      { message: MESSAGES.noSupportedCritic },
    )
  }
})

test("model.resolve fallback switches within the same provider and leaves cross-provider models alone", async () => {
  {
    const sameProviderClaude = model(PROVIDER, "claude-via-opencode-go", { family: "claude" })
    const { ctx, calls } = createMockContext(undefined, {
      models: [GPT, sameProviderClaude, CLAUDE],
    })
    await setupRubberDuck(ctx)
    const event = {
      sessionID: "child",
      agent: RUBBER_DUCK_AGENT_ID,
      kind: "primary",
      model: { providerID: PROVIDER, id: "gpt-6.1-sol" },
    }
    await calls.sessionHooks.get("experimental.model.resolve")(event)
    assert.deepEqual(event.model, { providerID: PROVIDER, id: "claude-via-opencode-go" })
  }
  {
    const otherProviderClaude = model("anthropic", "claude-other", { family: "claude" })
    const { ctx, calls } = createMockContext(undefined, {
      models: [GPT, otherProviderClaude],
    })
    await setupRubberDuck(ctx)
    const event = {
      sessionID: "child",
      agent: RUBBER_DUCK_AGENT_ID,
      kind: "primary",
      model: { providerID: PROVIDER, id: "gpt-6.1-sol" },
    }
    await calls.sessionHooks.get("experimental.model.resolve")(event)
    assert.deepEqual(event.model, { providerID: PROVIDER, id: "gpt-6.1-sol" })
  }
  {
    const { ctx, calls } = createMockContext(undefined)
    await setupRubberDuck(ctx)
    const alreadyClaude = {
      sessionID: "child",
      agent: RUBBER_DUCK_AGENT_ID,
      kind: "primary",
      model: { providerID: PROVIDER, id: "claude-opus-4.7" },
    }
    await calls.sessionHooks.get("experimental.model.resolve")(alreadyClaude)
    assert.deepEqual(alreadyClaude.model, { providerID: PROVIDER, id: "claude-opus-4.7" })
  }
})
