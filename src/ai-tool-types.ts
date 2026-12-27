export type ToolCall = { name: string; arguments: Record<string, unknown> };
export class AiToolError extends Error {
  constructor(message: string, public readonly diagnostic: { failedIndex: number; tool: string }) { super(message); this.name = "AiToolError"; }
}
