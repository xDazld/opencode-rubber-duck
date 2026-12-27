export type ModelRef = {
  providerID: string
  id: string
  variant?: string
}

export type ModelStrategy = "complementary" | "inherit" | "specific"

export type RubberDuckConfig = {
  enabled: boolean
  subagentDisabled: boolean
  autoInvoke: boolean
  modelStrategy: ModelStrategy
  model?: ModelRef
}

export type ModelLike = {
  id?: string
  modelID?: string
  providerID?: string
  family?: string
  name?: string
  type?: string
  enabled?: boolean
  status?: string
  cost?: ReadonlyArray<{ input?: number; output?: number; [key: string]: unknown }>
  capabilities?: { tools?: boolean; [key: string]: unknown }
  time?: { released?: number; [key: string]: unknown }
  [key: string]: unknown
}

export type SessionLike = {
  id?: string
  parentID?: string
  model?: {
    providerID?: string
    id?: string
    modelID?: string
    variant?: string
  }
}
