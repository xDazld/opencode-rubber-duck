# opencode-rubber-duck

A port of GitHub Copilot's **Rubber Duck** critic feature to an OpenCode V2 server plugin.

The reference implementation is Copilot CLI `1.0.129` at:

`/home/dazld/.cache/copilot/pkg/linux-x64/1.0.129`

It was reconstructed from:

- `definitions/rubber-duck.agent.yaml` — the rubber-duck agent prompt and description
- `prebuilds/linux-x64/runtime.node` — the `/rubber-duck` command prompt, availability messages, system guidance, and model-selection behavior
- `prebuilds/linux-x64/cli-native.node` — the settings schema (`builtInAgents.rubberDuck`, `builtInAgents.rubberDuckAutoInvoke`, `subagents.*`)

## Features

- **`rubber-duck` subagent** with Copilot's exact critique prompt, description, and blocking/non-blocking/suggestion feedback structure.
- **`/rubber-duck` slash command** that asks the main agent to delegate an independent critique to the rubber-duck subagent, forwarding any additional instructions verbatim (including multiline text).
- **Auto-invocation guidance** injected into the main agent's system prompt. `autoInvoke` defaults to `true`, so the main agent is told to consult the rubber duck proactively at key milestones (especially after planning and before implementing). When it is off, the selective guidance is used instead.
- **Complementary critic model selection**, matching Copilot's default for rubber-duck: opposite model family (GPT sessions get Claude, Claude sessions get GPT, other families get a supported GPT or Claude critic) chosen from the session model's own provider so the session provider's credentials are used. Selection is deterministic and prefers a similarly priced model. It can be configured to inherit the session model or use a specific model instead.
- **Copilot-compatible availability errors**, including warnings for child/subagent sessions, missing critic models, an unloaded model catalog, and a disabled subagent.

## Install

This directory is a local OpenCode plugin package. Add it to `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/home/dazld/Projects/opencode-rubber-duck"
  ]
}
```

Or load it from a project-local `.opencode/plugins/opencode-rubber-duck` directory. The package is written in TypeScript for Bun and exports its server part from `src/index.ts`.

## Usage

Use the slash command:

```text
/rubber-duck
/rubber-duck focus on the concurrency plan and the migration risks
```

The command injects this instruction into the current session:

> The user has requested a rubber duck review via the /rubber-duck command. Use the subagent tool with agent: "rubber-duck" to get an independent critique of your current approach, plan, or recent work. Summarize the relevant context for the rubber duck agent so it has what it needs to evaluate it.

Any text after `/rubber-duck` is appended after `Additional instructions: `, preserving indentation and line breaks.

The main agent can also call the `rubber-duck` subagent directly when it wants a second opinion.

## Configuration

Options can be passed in the object form of the `plugins` entry. Both the flat shorthand and Copilot's nested settings shape are accepted.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/home/dazld/Projects/opencode-rubber-duck",
      "options": {
        "enabled": true,
        "autoInvoke": true,
        "model": "complementary"
      }
    }
  ]
}
```

### Copilot-compatible shape

```jsonc
{
  "plugins": [
    {
      "package": "/home/dazld/Projects/opencode-rubber-duck",
      "options": {
        "builtInAgents": {
          "rubberDuck": true,
          "rubberDuckAutoInvoke": true
        },
        "subagents": {
          "disabledSubagents": [],
          "agents": {
            "rubber-duck": {
              "model": "complementary",
              "autoInvoke": true
            }
          }
        }
      }
    }
  ]
}
```

### Options

| Option | Copilot equivalent | Default | Behavior |
| --- | --- | --- | --- |
| `enabled` | `builtInAgents.rubberDuck` | `true` | When `false`, the plugin registers nothing. |
| `autoInvoke` | `builtInAgents.rubberDuckAutoInvoke` / `subagents.agents["rubber-duck"].autoInvoke` | `true` | Selects proactive vs. selective system-prompt guidance. |
| `disabled` | `subagents.disabledSubagents` containing `"rubber-duck"` | `false` | Removes the subagent and hooks; `/rubber-duck` reports that the subagent is disabled. |
| `model` | `subagents.agents["rubber-duck"].model` | `"complementary"` | `"complementary"` / `"default"`, `"inherit"`, or a specific model such as `"anthropic/claude-sonnet-5-5#high"`. |
| `disabledSubagents` | `subagents.disabledSubagents` | `[]` | Shorthand for disabling the `"rubber-duck"` subagent. |
| `modelStrategy` | — | — | Alternative to `model`: `"complementary"`, `"inherit"`, or `"specific"` (with `model`). |

Precedence: explicit flat options (`enabled`, `autoInvoke`, `model`) win over nested Copilot settings. Per-agent `autoInvoke` wins over `builtInAgents.rubberDuckAutoInvoke`.

## Complementary model selection

When the strategy is `complementary` (the default), the plugin:

1. Finds the current session model from the session, falling back to OpenCode's default model.
2. Classifies model families from `family`, `name`, `id`, and `providerID` (GPT/OpenAI, Claude/Anthropic, Gemini/Google, Grok, Mistral, Llama, DeepSeek, Qwen, and so on).
3. Chooses an opposite-family critic **from that same provider**:
   - GPT session → Claude critic
   - Claude session → GPT critic
   - Any other session family → GPT or Claude critic
   - Models from other providers are never selected for the complementary strategy.
4. Skips disabled, non-chat, non-tool-capable models; prefers active models, then the model closest in price to the session model, then the newest release.

The critic model is applied through the `subagent` tool's `model` input. An `experimental.model.resolve` hook is also registered as a fallback for rubber-duck child sessions that are created outside that tool path; OpenCode's resolve hook can only switch within the selected model's provider.

If the session model's provider has no suitable GPT or Claude critic, `/rubber-duck` reports:

> The current model has no supported critic model. Select another supported GPT or Claude model.

In that case, configure a specific model from another provider with `"model": "provider/model"`, or use `"model": "inherit"` to keep the session model.

## Differences from Copilot CLI

- Tool names are adapted to OpenCode: Copilot's `task` tool / `agent_type: "rubber-duck"` becomes OpenCode's `subagent` tool / `agent: "rubber-duck"`.
- Copilot's `mode: "sync" | "background"` parameter has no OpenCode equivalent (OpenCode subagents always run in the background), so `mode` instructions were omitted.
- Copilot's dynamic `/rubber-duck` command hiding is approximated by runtime validation inside the command, since OpenCode command transforms are global rather than per-session.
- Copilot's `/subagents` interactive configuration screen and feature-flag rollout service are replaced by plugin options and live model-catalog inspection.
- Complementary critic models are restricted to the session model's own provider so the provider credentials of the main session are reused. Use an explicit `model` option if you want a specific cross-provider critic.

## Development

The project uses Bun and TypeScript. Install development dependencies with `bun install`, then run:

```sh
bun run typecheck
bun test
```

Or run both together:

```sh
bun run check
```

The test suite uses Bun's built-in test runner and covers configuration normalization, model-family classification and complementary selection, agent/command registration, availability errors, system-prompt guidance, subagent tool model routing, and the model-resolution fallback.
