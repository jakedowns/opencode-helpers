/**
 * @jakedowns/opencode-nudge
 *
 * Shared host adapter. Producers submit candidates; this layer owns delivery.
 */

export { default } from "./plugin.js";
export * from "./contract.js";
export { createNudgeAdapter, defaultNudgeStatePath } from "./adapter.js";
export {
  attachNudge,
  attachedNudge,
  type AttachNudgeOptions,
  type AttachedNudge,
  type NudgePluginContext,
} from "./host.js";
export { logNudge, nudgeLogPath, readNudgeTail } from "./log.js";
export { NudgeRpc } from "./rpc.js";
export { createNudgeTool } from "./tool.js";
export * from "./config.js";
export type { NudgeToolDefinition, NudgeToolOptions } from "./tool.js";
