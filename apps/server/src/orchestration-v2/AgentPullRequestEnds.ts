import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestKey } from "@t3tools/contracts/threadPullRequest";
import { threadPullRequestKeyOf } from "../sourceControl/threadPullRequests.ts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

/**
 * A merge or close an agent ran, with the pull requests it names: a shell command by number, the
 * merge tool by the key of each pull request it resolved.
 */
export interface AgentPullRequestEnd {
  readonly named: ReadonlySet<number | string> | "any";
  readonly succeeded: boolean;
}

/**
 * Each thread's merge and close commands, by item. One stays while it runs and, if it succeeded,
 * until the read at its end is done. That read ends the watch without a wake, so a goal must not
 * pause for the watch meanwhile.
 */
export class AgentPullRequestEnds extends Context.Service<
  AgentPullRequestEnds,
  { readonly byThread: Map<ThreadId, Map<string | symbol, AgentPullRequestEnd>> }
>()("t3/orchestration-v2/AgentPullRequestEnds") {}

export const layer = Layer.sync(AgentPullRequestEnds, () => ({ byThread: new Map() }));

export const endsPullRequest = ({ named }: AgentPullRequestEnd, link: ThreadPullRequestKey) =>
  named === "any" || named.has(link.number) || named.has(threadPullRequestKeyOf(link));
