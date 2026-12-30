// Provider-anchored role defaults. Change any route on its single line; profile
// roleRoutes overrides may replace either role without rebuilding the kit.
export const BUILTIN_ROLE_ROUTES: RoleRoutes = {
  berget: {
    coordinator: { provider: "berget", model: "deepseek-ai/DeepSeek-V4.1-Flash-1214", reasoningEffort: "medium" },
    worker: { provider: "berget", model: "zai-org/GLM-5.3-Flash", reasoningEffort: "low" },
  },
  "github-copilot": {
    coordinator: { provider: "github-copilot", model: "claude-sonnet-5.5", reasoningEffort: "medium" },
    worker: { provider: "github-copilot", model: "claude-haiku-5.5", reasoningEffort: "low" },
  },
}

export interface ModelRoute { provider: string; model: string; reasoningEffort?: string }
export type RoleRoutes = Record<string, { coordinator: ModelRoute; worker: ModelRoute }>

/** Current selection is authoritative, falling back to live options when absent. */
export function providerOfAgent(agent: unknown): string | undefined {
  const a = agent as { model?: { current?: () => { provider?: unknown } | undefined }; options?: { provider?: unknown } } | undefined
  try {
    const selected = a?.model?.current?.()?.provider
    if (typeof selected === "string" && selected.trim()) return selected.trim()
  } catch { /* An unavailable selection can still have live options. */ }
  try {
    const configured = a?.options?.provider
    return typeof configured === "string" && configured.trim() ? configured.trim() : undefined
  } catch { return undefined }
}

function parseRoute(input: unknown): ModelRoute {
  let value: unknown = input
  if (typeof input === "string") {
    const at = input.lastIndexOf("@")
    const route = at < 0 ? input : input.slice(0, at)
    const slash = route.indexOf("/")
    value = { provider: route.slice(0, slash), model: route.slice(slash + 1), ...(at < 0 ? {} : { reasoningEffort: input.slice(at + 1) }) }
    if (slash < 1) throw new Error("roleRoutes: route must be provider/model[@effort]")
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("roleRoutes: invalid route")
  const r = value as Record<string, unknown>
  if (typeof r.provider !== "string" || !r.provider.trim() || typeof r.model !== "string" || !r.model.trim() || (r.reasoningEffort !== undefined && (typeof r.reasoningEffort !== "string" || !r.reasoningEffort.trim())) || Object.keys(r).some(k => !["provider", "model", "reasoningEffort"].includes(k))) throw new Error("roleRoutes: invalid route")
  return { provider: r.provider.trim(), model: r.model.trim(), ...(r.reasoningEffort === undefined ? {} : { reasoningEffort: (r.reasoningEffort as string).trim() }) }
}

/** Merge validated profile overrides, requiring both roles for new providers. */
export function mergeRoleRoutes(overrides?: unknown): RoleRoutes {
  const result: RoleRoutes = { ...BUILTIN_ROLE_ROUTES }
  if (overrides === undefined) return result
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new Error("roleRoutes: expected provider map")
  for (const [provider, value] of Object.entries(overrides)) {
    if (!provider.trim() || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("roleRoutes: invalid provider block")
    const block = value as Record<string, unknown>
    if (Object.keys(block).some(k => k !== "coordinator" && k !== "worker")) throw new Error("roleRoutes: invalid role")
    const coordinator = block.coordinator === undefined ? result[provider]?.coordinator : parseRoute(block.coordinator)
    const worker = block.worker === undefined ? result[provider]?.worker : parseRoute(block.worker)
    if (!coordinator || !worker) throw new Error("roleRoutes: new providers require coordinator and worker")
    result[provider] = { coordinator, worker }
  }
  return result
}
