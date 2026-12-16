/**
 * WI-122 — re-export shim (WI-124): the handover checklist moved to
 * @hive/dsh-board/lib/handover.js so the board's own close tool composes the
 * SAME advisory the /board-close command does, without importing evolution
 * (which would cycle the workspace). This module keeps the original import
 * path alive for every consumer inside this package (src/index.ts re-exports
 * it at the package root, and the wi-122-handover suite reads the same
 * surface).
 */
export {
  formatHandoverAdvisory,
  handoverChecklist,
  hasDreamResidue,
  type HandoverCheck,
} from "@hive/dsh-board/lib/handover"
