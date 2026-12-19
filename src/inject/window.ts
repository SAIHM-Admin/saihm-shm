export const AGENT_ID_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;

export interface InjectionWindowParts {
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly compactCount?: number;
}

export function injectionWindowId(
  parts: InjectionWindowParts,
): string | undefined {
  const { sessionId, agentId, compactCount } = parts;
  if (typeof sessionId !== "string" || sessionId.trim() === "")
    return undefined;
  if (!Number.isInteger(compactCount) || (compactCount as number) < 0) {
    return undefined;
  }
  if (sessionId.includes("/")) return undefined;
  if (agentId !== undefined && (typeof agentId !== "string" || !AGENT_ID_PATTERN.test(agentId))) return undefined;
  const who = agentId === undefined ? sessionId.trim() : `${sessionId.trim()}/agent-${agentId}`;
  return `${who}#${compactCount as number}`;
}
