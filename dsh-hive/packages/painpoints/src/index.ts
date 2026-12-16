/**
 * @hive/dsh-painpoints — pain-point journal service + 3 tools.
 *
 * `ctx.painpoints` exposes the journal IO (verbatim port of the OpenCode
 * plugin's `src/lib/painpoint-journal.ts` — only imports change); the three
 * `hive_*painpoint*` tools are registered via defineTool() (auto arg
 * validation — the direct analogue of OpenCode's `tool()`).
 *
 * Pain points are HARNESS/WORKFLOW friction, problem-only (no solution field
 * by design), kept strictly separate from dream residue.
 */

import { Service } from "@deepseek-ai/cordis"
import z from "@deepseek-ai/schemastery"
import { defineTool } from "@deepseek-ai/dsh-tools"
import {
  appendPainpoint,
  listPainpoints,
  formatPainpointsForReview,
  harvestPainpoints,
  formatPainpointsForHarvest,
  type PainpointFile,
} from "./lib/painpoint-journal.js"

declare module "@deepseek-ai/cordis" {
  interface Context {
    painpoints: Painpoints
    tools: import("@deepseek-ai/dsh-tools").ToolRuntime
  }
}

/** Resolve the worker identity + session id from a tool execution context. */
function resolveCaller(exec: { agent?: unknown }): { worker: string; sessionID: string } {
  const agent = exec.agent as { session?: { id?: string }; id?: string } | undefined
  const sessionID = agent?.session?.id ?? agent?.id ?? "unknown-session"
  // Under dsh there is no capability roster yet (Phase 3); the worker name is
  // the agent/preset id when available, else the session id.
  const worker = agent?.id ?? sessionID
  return { worker, sessionID }
}

import type { ContentBlock } from "@deepseek-ai/dsh-llm"
import fs from "node:fs"
import path from "node:path"

const TEXT_OUT = {
  schema: { type: "string" },
  render: (_args: unknown, value: string): ContentBlock[] => [{ type: "text", text: value }],
} as const

// ── P2 dual-name alias cycle (helm-rebrand-design.md §2.5/§3) ────────────────
// Each hive_*painpoint* tool ALSO registers its canonical helm_* name on the
// SAME definition: the alias is a spread of the built ToolDefinition with only
// name + description replaced, so compiled parameter schema, output schema,
// output.render, and the exact execute closure are shared BY REFERENCE — never
// a behavior fork. Old names stay live and untouched until the P5 alias
// retirement; alias descriptions carry the dual-name note. No cross-package
// import for one data table: the monorepo-wide census lives in
// @hive/dsh-evolution HELM_TOOL_ALIASES, and
// evolution/test/tool-gate-sync.test.mjs asserts this table stays in step.
const HELM_PAINPOINT_ALIASES: Readonly<Record<string, string>> = {
  hive_note_painpoint: "helm_note_painpoint",
  hive_painpoints_list: "helm_painpoints_list",
  hive_painpoints_harvest: "helm_painpoints_harvest",
} as const

const helmAliasNote = (legacy: string): string =>
  ` [Canonical HELM name for the legacy "${legacy}" spelling — both names run this same tool until the P5 alias retirement (naming frozen now → one telemetry release counts actual tool-name usage → the legacy spelling drops).]`

/** P5: the LEGACY side names the canonical twin too (canonical is primary; pure description text). */
const helmLegacyNote = (canon: string): string =>
  ` [Legacy compat alias of "${canon}" — the canonical HELM name is primary; both names run this same tool until the P5 alias retirement.]`

/**
 * P5 naming telemetry — one fire-and-forget
 * `{ kind: "tool", tool: <invoked spelling> }` line per invocation into the
 * SAME `.helm/hive-usage.jsonl` ledger evolution's UsageLog writes (the
 * painpoints service carries the workspace root). The tool name comes from
 * exec.name — THE INVOKED spelling — so the one shared execute closure
 * counts alias calls under the alias name. A failed append is a lost
 * telemetry line only, never a tool failure.
 */
const withToolUsage = (def: import("@deepseek-ai/dsh-tools").ToolDefinition, directory: string): import("@deepseek-ai/dsh-tools").ToolDefinition => ({
  ...def,
  execute: (args: unknown, exec: import("@deepseek-ai/dsh-tools").ToolRunContext) => {
    try {
      const file = path.join(directory, ".helm", "hive-usage.jsonl")
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), kind: "tool", tool: exec.name || def.name }) + "\n")
    } catch {
      // fire-and-forget telemetry — a lost line never breaks the call
    }
    return def.execute(args, exec)
  },
})

const helmAlias = (def: import("@deepseek-ai/dsh-tools").ToolDefinition): import("@deepseek-ai/dsh-tools").ToolDefinition | undefined => {
  const alias = HELM_PAINPOINT_ALIASES[def.name]
  if (alias === undefined) return undefined
  return { ...def, name: alias, description: def.description + helmAliasNote(def.name) }
}

export class Painpoints extends Service {
  // The dsh loader applies the DEFAULT export only and ignores its named
  // siblings — inject must live on the class itself (cordis reads static
  // `inject` from the plugin constructor).
  static inject = ["tools"]
  static Config = z.object({
    // Workspace root (the dir containing `.helm/`). Default: process cwd.
    directory: z.string().default(process.cwd()),
  })

  readonly directory: string

  constructor(ctx: import("@deepseek-ai/cordis").Context, config: { directory: string }) {
    super(ctx, "painpoints")
    this.directory = config.directory

    ctx.effect(() => {
      // P2 dual-name alias cycle: this effect-local register() mounts the
      // canonical helm_* twin of every definition it receives, on the SAME
      // schema/execute (see HELM_PAINPOINT_ALIASES above) — the returned
      // disposer lifts both spellings together.
      // P5: the ONE registration seam — naming telemetry, then the legacy
      // def (LEGACY note) + the helm_* twin (CANONICAL note, base
      // description) on the SAME instrumented def.
      const register = (def: import("@deepseek-ai/dsh-tools").ToolDefinition): (() => void) => {
        const alias = helmAlias(def)
        const instrumented = withToolUsage(def, this.directory)
        const mainDef = alias
          ? { ...instrumented, description: instrumented.description + helmLegacyNote(alias.name) }
          : instrumented
        const aliasDef = alias
          ? { ...instrumented, name: alias.name, description: def.description + helmAliasNote(def.name) }
          : undefined
        const main = ctx.tools.register(mainDef)
        const aliasDisposer = aliasDef ? ctx.tools.register(aliasDef) : undefined
        return () => { main(); aliasDisposer?.() }
      }
      const d1 = register(defineTool({
        name: "hive_note_painpoint",
        description:
          "Jot down a HARNESS or WORKFLOW pain point the moment you hit it — a friction in the tools, environment, or process (NOT a bug in the code you're building). " +
          "Capture the problem and the context needed to understand it later: what you were doing, what was slow or painful, what information you needed and couldn't easily get, and where (file paths, commands, cycle counts, retries). " +
          "CRITICAL DISCIPLINE — capture the PROBLEM ONLY. Do NOT propose, hint at, or record a solution: there is no solution field on purpose. Fixes come later, with fresh eyes; a premature fix jotted mid-frustration usually anchors on the wrong cause. " +
          "This is a stricter sibling of helm_dream_residue, kept in a separate log. Use helm_dream_residue for general cross-session learnings; use THIS only for concrete harness/workflow friction worth fixing. " +
          "The tool resolves your identity automatically; you do NOT pass your own name.",
        parameters: {
          problem: {
            type: "string", required: true,
            description: "The pain point itself — what was frustrating, slow, or missing. State the problem, not a fix.",
          },
          context: {
            type: "string", required: true,
            description: "Everything needed to understand the problem later: what you were doing, what was painful, what info you needed, and where (file paths, commands, cycle/retry counts). Do NOT include a proposed solution.",
          },
        },
        output: TEXT_OUT,
        execute: async (args, exec) => {
          const { worker, sessionID } = resolveCaller(exec)
          this.append(worker, sessionID, args.problem, args.context)
          return `Pain point captured (problem-only, no fix — as intended). Logged for \`${worker}\` in this session's pain-point log. Review anytime with helm_painpoints_list.`
        },
      }))

      const d2 = register(defineTool({
        name: "hive_painpoints_list",
        description:
          "List all currently-open HARNESS/WORKFLOW pain points across sessions (captured via helm_note_painpoint). " +
          "Read-only review: reads the raw pain-point logs and returns each open problem with its context, so the user — or a fresh-eyes pass looking to propose fixes — can review them anytime. " +
          "These are deliberately problems-only (no solutions attached). Use this before a workflow-improvement pass, or when the user asks 'what's been annoying us lately'.",
        parameters: {},
        output: TEXT_OUT,
        execute: async () => formatPainpointsForReview(this.list()),
      }))

      const d3 = register(defineTool({
        name: "hive_painpoints_harvest",
        description:
          "Harvest all open HARNESS/WORKFLOW pain points for the dreamtime consolidation workflow, then archive them so the next session starts clean. " +
          "Analogous to helm_dream_harvest but SEPARATE: pain points are harness-fix CANDIDATES, not dream feedstock — do NOT compress them into insights/warnings/songlines/shadows. Surface them to the user (or a fresh-eyes pass) as concrete workflow problems to fix. " +
          "By default the logs are atomically archived after reading (peek=true reads without clearing). " +
          "Call this during the dreamtime harvest step, alongside helm_dream_harvest. If you only want to review without clearing, use helm_painpoints_list instead.",
        parameters: {
          peek: {
            type: "boolean",
            description: "If true, read pain points without archiving them (non-destructive peek). Default false — harvest and archive.",
          },
        },
        output: TEXT_OUT,
        execute: async (args) => formatPainpointsForHarvest(this.harvest(!args.peek)),
      }))

      return () => { d1(); d2(); d3() }
    }, "painpoints.tools()")
  }

  append = (worker: string, sessionID: string, problem: string, context: string) =>
    appendPainpoint(this.directory, worker, sessionID, problem, context)
  list = (): PainpointFile[] => listPainpoints(this.directory)
  harvest = (clear?: boolean): PainpointFile[] => harvestPainpoints(this.directory, clear)
}

export default Painpoints
export const name = "painpoints"
