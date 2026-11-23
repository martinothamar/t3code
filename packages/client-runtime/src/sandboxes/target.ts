import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ConnectionTarget } from "../connection/model.ts";

const CONNECTION_ID_PREFIX = "agentctl:";

/** One id per host, Sandbox and environment, so a recreated Sandbox pairs again. */
export const sandboxConnectionId = (
  hostEnvironmentId: EnvironmentId,
  name: string,
  environmentId: EnvironmentId,
) => `${CONNECTION_ID_PREFIX}${hostEnvironmentId}:${name}:${environmentId}`;

/** The host and Sandbox an environment connects to, or null for any other environment. */
export function sandboxForTarget(
  target: ConnectionTarget,
): { readonly hostEnvironmentId: EnvironmentId; readonly name: string } | null {
  if (
    target._tag !== "BearerConnectionTarget" ||
    !target.connectionId.startsWith(CONNECTION_ID_PREFIX)
  ) {
    return null;
  }
  const [host, name] = target.connectionId.slice(CONNECTION_ID_PREFIX.length).split(":");
  return host && name ? { hostEnvironmentId: EnvironmentId.make(host), name } : null;
}
