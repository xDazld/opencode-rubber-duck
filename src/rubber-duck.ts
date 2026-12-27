import type { Context } from "@opencode/plugin/promise/plugin"
import {
  ADDITIONAL_INSTRUCTIONS_PREFIX,
  COLLABORATING_WITH_RUBBER_DUCK_AUTO,
  COLLABORATING_WITH_RUBBER_DUCK_SELECTIVE,
  MESSAGES,
  RUBBER_DUCK_AGENT_ID,
  RUBBER_DUCK_AGENT_NAME,
  RUBBER_DUCK_COMMAND_DESCRIPTION,
  RUBBER_DUCK_COMMAND_NAME,
  RUBBER_DUCK_COMMAND_PROMPT,
  RUBBER_DUCK_DESCRIPTION,
  RUBBER_DUCK_PROMPT,
  RUBBER_DUCK_REVIEW_GUIDANCE_AUTO,
  RUBBER_DUCK_REVIEW_GUIDANCE_SELECTIVE,
} from "./constants"
import { formatModelRef, normalizeConfig } from "./config"
import {
  CRITIC_FAMILIES,
  classifyModelFamily,
  findModelInfo,
  isUsableModel,
  normalizeModelList,
  selectComplementaryModel,
  unwrapModel,
} from "./models"
import type { ModelLike, SessionLike } from "./types"

function unwrapSession(value: unknown): SessionLike | undefined {
  if (!value || typeof value !== "object") return undefined
  const record = value as Record<string, any>
  if (record.data && typeof record.data === "object" && record.data.id) {
    return record.data as SessionLike
  }
  return record as SessionLike
}

async function getSession(ctx: Context, sessionID: string): Promise<SessionLike | undefined> {
  return unwrapSession(await ctx.session.get({ sessionID }))
}

async function listModels(ctx: Context): Promise<ModelLike[]> {
  return normalizeModelList(await ctx.model.list())
}

/** Resolve the selected model for a session, falling back to the server default. */
async function getSessionModel(
  ctx: Context,
  session: SessionLike | undefined,
): Promise<ModelLike | undefined> {
  const selected = session?.model
  if (
    selected &&
    typeof selected === "object" &&
    selected.providerID &&
    (selected.id ?? selected.modelID)
  ) {
    return selected as ModelLike
  }
  const fallback = unwrapModel(await ctx.model.default())
  if (!fallback) return undefined
  const id = fallback.id ?? fallback.modelID
  if (!fallback.providerID || !id) return undefined
  return { ...fallback, providerID: fallback.providerID, id }
}

function agentFromToolInput(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined
  const record = input as Record<string, unknown>
  const value = record.agent ?? record.agent_type ?? record.subagent_type
  return typeof value === "string" ? value : undefined
}

function isSubagentTool(tool: string): boolean {
  return tool === "subagent" || tool === "task"
}

/**
 * Register the rubber-duck subagent, its `/rubber-duck` command, complementary
 * model selection, and auto-invocation guidance.
 */
export async function setupRubberDuck(ctx: Context): Promise<void> {
  const config = normalizeConfig(ctx.options)
  if (!config.enabled) return

  const rubberDuckDisabled = config.subagentDisabled

  // Register the subagent unless the user disabled it through subagents.disabledSubagents.
  if (!rubberDuckDisabled) {
    await ctx.agent.transform((editor) => {
      editor.update(RUBBER_DUCK_AGENT_ID, (agent) => {
        agent.name = RUBBER_DUCK_AGENT_NAME as typeof agent.name
        agent.description = RUBBER_DUCK_DESCRIPTION
        agent.mode = "subagent"
        agent.hidden = false
        agent.system = RUBBER_DUCK_PROMPT
        if (config.modelStrategy === "specific" && config.model) {
          agent.model = config.model as unknown as NonNullable<typeof agent.model>
        } else {
          // "complementary" is resolved per session in the tool and model hooks;
          // "inherit" deliberately leaves the model unset so OpenCode inherits the parent.
          delete agent.model
        }
      })
    })
  }

  // Register /rubber-duck for every enabled configuration. If the subagent is
  // disabled, invoking the command reports the same message Copilot uses.
  await ctx.command.transform((editor) => {
    editor.add({
      name: RUBBER_DUCK_COMMAND_NAME,
      description: RUBBER_DUCK_COMMAND_DESCRIPTION,
      execute: async ({ sessionID, prompt, delivery }) => {
        if (rubberDuckDisabled) throw new Error(MESSAGES.subagentDisabled)

        const session = await getSession(ctx, sessionID)
        if (session?.parentID) throw new Error(MESSAGES.subagentCannotStart)

        const models = await listModels(ctx)
        if (models.length === 0) throw new Error(MESSAGES.catalogNotLoaded)

        const sessionModel = await getSessionModel(ctx, session)
        if (config.modelStrategy === "complementary") {
          if (!selectComplementaryModel(sessionModel, models)) {
            throw new Error(MESSAGES.noSupportedCritic)
          }
        } else if (config.modelStrategy === "specific") {
          const configured = findModelInfo(config.model, models)
          if (!configured || !isUsableModel(configured)) {
            throw new Error(MESSAGES.noSupportedCritic)
          }
        }

        const additional = typeof prompt?.text === "string" ? prompt.text : ""
        const text =
          additional.trim().length > 0
            ? `${RUBBER_DUCK_COMMAND_PROMPT}\n\n${ADDITIONAL_INSTRUCTIONS_PREFIX}${additional}`
            : RUBBER_DUCK_COMMAND_PROMPT

        await ctx.session.prompt({ ...prompt, sessionID, text, delivery })
      },
    })
  })

  if (rubberDuckDisabled) return

  // Inject the same collaboration guidance Copilot gives its main agent.
  await ctx.session.hook("context", async (event) => {
    if (event.agent === RUBBER_DUCK_AGENT_ID) return

    let session: SessionLike | undefined
    try {
      session = await getSession(ctx, event.sessionID)
    } catch {
      return
    }
    if (!session || session.parentID) return

    let models: ModelLike[]
    try {
      models = await listModels(ctx)
    } catch {
      return
    }
    if (models.length === 0) return

    const sessionModel = await getSessionModel(ctx, session)
    if (config.modelStrategy === "complementary") {
      if (!selectComplementaryModel(sessionModel, models)) return
    } else if (config.modelStrategy === "specific") {
      const configured = findModelInfo(config.model, models)
      if (!configured || !isUsableModel(configured)) return
    }

    if (
      event.system.some(
        (part) =>
          part?.type === "text" &&
          typeof part.text === "string" &&
          part.text.includes("<collaborating_with_rubber_duck>"),
      )
    ) {
      return
    }

    const guidance = config.autoInvoke
      ? `${COLLABORATING_WITH_RUBBER_DUCK_AUTO}\n\n${RUBBER_DUCK_REVIEW_GUIDANCE_AUTO}`
      : `${COLLABORATING_WITH_RUBBER_DUCK_SELECTIVE}\n\n${RUBBER_DUCK_REVIEW_GUIDANCE_SELECTIVE}`
    event.system.push({ type: "text", text: guidance })
  })

  // Choose the critic model when the main agent delegates through the built-in
  // subagent tool. The tool accepts an explicit `model` string, which lets us
  // pick an opposite-family model from the session model's own provider.
  await ctx.tool.hook("execute.before", async (event) => {
    if (!isSubagentTool(event.tool)) return
    if (!event.input || typeof event.input !== "object") return
    if (agentFromToolInput(event.input) !== RUBBER_DUCK_AGENT_ID) return
    const input = event.input as Record<string, any>
    if (input.model) return

    if (config.modelStrategy === "specific") {
      input.model = formatModelRef(config.model)
      return
    }
    if (config.modelStrategy === "inherit") return

    const models = await listModels(ctx)
    if (models.length === 0) throw new Error(MESSAGES.catalogNotLoaded)

    const session = await getSession(ctx, event.sessionID)
    const sessionModel = await getSessionModel(ctx, session)
    const critic = selectComplementaryModel(sessionModel, models)
    if (!critic) throw new Error(MESSAGES.noSupportedCritic)
    const criticId = critic.id ?? critic.modelID
    input.model = formatModelRef({ providerID: critic.providerID!, id: criticId! })
  })

  // Fallback for rubber-duck requests that reach model resolution without the
  // tool hook above (for example, direct session creation). OpenCode's resolve
  // hook can only switch within the selected model's provider.
  await ctx.session.hook("experimental.model.resolve", async (event) => {
    if (config.modelStrategy !== "complementary") return
    if (event.agent !== RUBBER_DUCK_AGENT_ID || event.kind !== "primary") return

    let session: SessionLike | undefined
    try {
      session = await getSession(ctx, event.sessionID)
    } catch {
      return
    }
    if (!session?.parentID) return

    let parent: SessionLike | undefined
    try {
      parent = await getSession(ctx, session.parentID)
    } catch {
      return
    }
    if (!parent) return

    let models: ModelLike[]
    try {
      models = await listModels(ctx)
    } catch {
      return
    }
    if (models.length === 0) return

    const parentModel = await getSessionModel(ctx, parent)
    if (!parentModel) return

    const parentFamily = classifyModelFamily(findModelInfo(parentModel, models) ?? parentModel)
    const currentFamily = classifyModelFamily(event.model)
    if (currentFamily !== parentFamily && CRITIC_FAMILIES.includes(currentFamily)) return

    const critic = selectComplementaryModel(parentModel, models)
    if (!critic) return
    const criticId = critic.id ?? critic.modelID
    if (!criticId || critic.providerID !== event.model.providerID) return
    event.model = { providerID: critic.providerID, id: criticId } as typeof event.model
  })
}
