import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import {
  projectRepositoryIdentities,
  type OrchestrationProjectShell,
} from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { PullRequestRef, PullRequestSummary } from "@t3tools/contracts/pullRequest";
import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { canonicalizeGitCafePullRequestUrl } from "@t3tools/source-control-definitions/registry";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";
import { pullRequestSyncKey } from "./pullRequestSyncKey.ts";

export interface PullRequestTarget {
  readonly url?: string | undefined;
  readonly repository?: string | undefined;
  readonly number?: number | undefined;
  readonly host?: string | undefined;
}

export class PullRequestUrlInvalidError extends Schema.TaggedError<PullRequestUrlInvalidError>()(
  "PullRequestUrlInvalidError",
  {},
) {
  override get message(): string {
    return "This is not a recognised pull request URL. For other HTTP(S) URLs, also pass repository and number.";
  }
}

export class PullRequestTargetIncompleteError extends Schema.TaggedError<PullRequestTargetIncompleteError>()(
  "PullRequestTargetIncompleteError",
  {},
) {
  override get message(): string {
    return "Pass url, or number and repository (default: this project's).";
  }
}

export class PullRequestBranchHasNoneError extends Schema.TaggedError<PullRequestBranchHasNoneError>()(
  "PullRequestBranchHasNoneError",
  {},
) {
  override get message(): string {
    return "This thread's branch has no known PR. Pass number, or open one with pull_request_create.";
  }
}

export class PullRequestHostRequiredError extends Schema.TaggedError<PullRequestHostRequiredError>()(
  "PullRequestHostRequiredError",
  {},
) {
  override get message(): string {
    return "This thread's project has no recognised remote. Pass host or url.";
  }
}

export class PullRequestUrlUnavailableError extends Schema.TaggedError<PullRequestUrlUnavailableError>()(
  "PullRequestUrlUnavailableError",
  {},
) {
  override get message(): string {
    return "This thread's project is on a host with no known pull request URL shape. Pass url.";
  }
}

export class PullRequestRepositoryInvalidError extends Schema.TaggedError<PullRequestRepositoryInvalidError>()(
  "PullRequestRepositoryInvalidError",
  {},
) {
  override get message(): string {
    return "Pass repository as owner/repo, without the host.";
  }
}

export class PullRequestHostAmbiguousError extends Schema.TaggedError<PullRequestHostAmbiguousError>()(
  "PullRequestHostAmbiguousError",
  { repository: Schema.String, hosts: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `This project's folder holds ${this.repository} on ${this.hosts.join(" and ")}. Name the pull request by its URL where the tool takes one, or use that host's CLI in its checkout.`;
  }
}

export type PullRequestTargetError =
  | PullRequestUrlInvalidError
  | PullRequestTargetIncompleteError
  | PullRequestHostRequiredError
  | PullRequestUrlUnavailableError
  | PullRequestRepositoryInvalidError
  | PullRequestHostAmbiguousError;

export interface ResolvedTarget {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
}

/**
 * The repository whose host and provider supply defaults for a repository-and-number input: the
 * project's own, or for a workspace folder, the checkout of that repository on the given host.
 * A repository the folder doesn't hold takes the host its checkouts share, and none when they
 * are on several, so the agent is asked for one rather than given a guess.
 */
function projectRepositoryFor(
  project: OrchestrationProjectShell | undefined,
  repository: string,
  host: string | undefined,
): RepositoryIdentity | null {
  if (project?.repositoryIdentity != null) return project.repositoryIdentity;
  const checkouts = (project?.workspaceRepositories ?? []).filter(
    (identity) => host === undefined || projectHostAndProvider(identity).host === host,
  );
  const held = checkouts.find((identity) => namesRepository(identity, repository));
  if (held !== undefined) return held;
  const hosts = new Set(checkouts.map((identity) => projectHostAndProvider(identity).host));
  return hosts.size === 1 ? (checkouts[0] ?? null) : null;
}

function namesRepository(identity: RepositoryIdentity, repository: string): boolean {
  const wanted = repository.toLowerCase();
  return [
    sourceControlDefinitions.repositorySelector(identity),
    identity.displayName,
    // The path below the host, which is how Azure names a repository in full.
    identity.canonicalKey.split("/").slice(1).join("/"),
  ].some((name) => name?.toLowerCase() === wanted);
}

/** The hosts a workspace folder holds `repository` on; none for a project rooted in one. */
export function hostsHolding(
  project: OrchestrationProjectShell | undefined,
  repository: string,
): ReadonlyArray<string> {
  if (project?.repositoryIdentity != null) return [];
  return [
    ...new Set(
      (project?.workspaceRepositories ?? [])
        .filter((identity) => namesRepository(identity, repository))
        .flatMap((identity) => projectHostAndProvider(identity).host ?? []),
    ),
  ];
}

/**
 * A workspace folder's checkout of `repository`, or without one, its only repository. Undefined
 * for a project rooted in a repository, and for a name the folder doesn't hold.
 */
export function workspaceCheckout(
  project: OrchestrationProjectShell,
  repository: string | undefined,
): RepositoryIdentity | undefined {
  if (project.repositoryIdentity != null) return undefined;
  const checkouts = project.workspaceRepositories ?? [];
  if (repository !== undefined) {
    return checkouts.find((identity) => namesRepository(identity, repository));
  }
  const repositories = new Set(checkouts.map((identity) => identity.canonicalKey));
  return repositories.size === 1 ? checkouts[0] : undefined;
}

/**
 * Where a folder's checkout is in a worktree thread: a worktree thread's folder is laid out like
 * the project's, so the checkout sits at the same place below it. Undefined for a checkout
 * outside the project folder.
 */
export function checkoutInWorktree(
  project: Pick<OrchestrationProjectShell, "workspaceRoot">,
  checkout: RepositoryIdentity,
  worktreePath: string,
): string | undefined {
  const root = project.workspaceRoot.replace(/[\\/]+$/u, "");
  const rootPath = checkout.rootPath;
  if (rootPath === undefined || !rootPath.startsWith(root)) return undefined;
  const below = rootPath.slice(root.length);
  if (below !== "" && !/^[\\/]/u.test(below)) return undefined;
  return `${worktreePath.replace(/[\\/]+$/u, "")}${below}`;
}

function projectHostAndProvider(identity: RepositoryIdentity | null): {
  readonly host: string | null;
  readonly kind: SourceControlProviderKind | null;
} {
  const kind = identity?.provider ?? null;
  if (!identity || kind === null) return { host: null, kind: null };
  return {
    host: sourceControlDefinitions.changeRequestHost(identity, kind),
    kind,
  };
}

// A known forge's change request URLs all parse, so anything else on its host is not one.
function hasKnownForge(host: string, project: OrchestrationProjectShell | undefined): boolean {
  if (sourceControlDefinitions.recognizeRemote(`https://${host}`)?.kind !== "unknown") return true;
  return (project === undefined ? [] : projectRepositoryIdentities(project)).some((identity) => {
    const projectHost = projectHostAndProvider(identity);
    return projectHost.kind !== "unknown" && projectHost.host?.toLowerCase() === host;
  });
}

export const resolveTarget = Effect.fn("PullRequestsToolkit.resolveTarget")(function* (
  input: PullRequestTarget,
  project: OrchestrationProjectShell | undefined,
) {
  if (input.url !== undefined) {
    const parsed = sourceControlDefinitions.parseChangeRequestUrl(input.url)?.link;
    if (parsed === undefined) {
      const url = URL.parse(input.url);
      if (
        url === null ||
        (url.protocol !== "https:" && url.protocol !== "http:") ||
        hasKnownForge(url.host.toLowerCase(), project) ||
        input.repository === undefined ||
        input.number === undefined
      ) {
        return yield* new PullRequestUrlInvalidError({});
      }
      return {
        ...normalizeThreadPullRequestKey({
          host: url.host,
          repository: input.repository,
          number: input.number,
        }),
        url: input.url,
      } satisfies ResolvedTarget;
    }
    return {
      ...normalizeThreadPullRequestKey(parsed),
      url: canonicalizeGitCafePullRequestUrl(input.url),
    } satisfies ResolvedTarget;
  }
  // A bare number names a PR in the project's own repository, or a workspace folder's only one.
  const ownRepository =
    project === undefined
      ? null
      : (project.repositoryIdentity ?? workspaceCheckout(project, undefined) ?? null);
  const projectHost = projectHostAndProvider(ownRepository);
  const onProjectHost =
    input.host === undefined ||
    projectHost.host === null ||
    URL.parse(`https://${input.host}`)?.hostname ===
      URL.parse(`https://${projectHost.host}`)?.hostname;
  const inputRepository =
    input.repository ??
    (ownRepository !== null && onProjectHost
      ? (sourceControlDefinitions.repositorySelector(ownRepository) ?? undefined)
      : undefined);
  if (inputRepository === undefined || input.number === undefined) {
    return yield* new PullRequestTargetIncompleteError({});
  }
  // A repository a folder holds on two hosts names neither; acting on the first could close the
  // wrong pull request.
  const hosts = input.host === undefined ? hostsHolding(project, inputRepository) : [];
  if (hosts.length > 1) {
    return yield* new PullRequestHostAmbiguousError({ repository: inputRepository, hosts });
  }
  const identity = projectRepositoryFor(project, inputRepository, input.host?.toLowerCase());
  // Azure DevOps tools name the project's repository by its bare name, which no URL can be built
  // from, so it is read as the project's full repository path.
  const own =
    project === undefined || identity === null || inputRepository.includes("/")
      ? null
      : pullRequestSyncKey(
          {
            projectId: project.id,
            host: input.host,
            repository: inputRepository,
            number: input.number,
          },
          identity,
        );
  const repositoryHost = projectHostAndProvider(identity);
  const host = (own?.host ?? input.host ?? repositoryHost.host)?.toLowerCase();
  if (host === undefined) {
    return yield* new PullRequestHostRequiredError({});
  }
  const repository = (own?.repository ?? inputRepository).toLowerCase();
  // Without a URL, a public forge host says what shape its change request URLs take;
  // any other host is taken to run the project's own forge.
  const recognizedKind = sourceControlDefinitions.recognizeRemote(`https://${host}`)?.kind;
  const kind =
    sourceControlDefinitions.findByPublicHost(host)?.kind ??
    (recognizedKind === "gitcafe" ? recognizedKind : repositoryHost.kind);
  const definition = kind === null ? null : sourceControlDefinitions.get(kind);
  // `onProjectHost` compares names only, and another port is another server.
  const requestedHost = URL.parse(`https://${input.host}`);
  const namesOtherPort =
    onProjectHost &&
    requestedHost !== null &&
    requestedHost.port !== "" &&
    requestedHost.host !== URL.parse(`https://${repositoryHost.host}`)?.host;
  const namesOwnRepository =
    identity !== null &&
    onProjectHost &&
    !namesOtherPort &&
    sourceControlDefinitions.repositorySelector(identity)?.toLowerCase() === repository;
  const url =
    definition?.changeRequestUrl({
      host,
      repository,
      number: input.number,
      remoteUrl: identity?.locator.remoteUrl,
      // Only this names a path the server is mounted below when the remote is SSH.
      ...(namesOwnRepository ? { webUrl: identity.webUrl } : {}),
    }) ?? null;
  if (url === null) {
    // A known forge returns no URL when the repository is not in its shape.
    return yield* definition === null || definition.kind === "unknown"
      ? new PullRequestUrlUnavailableError({})
      : new PullRequestRepositoryInvalidError({});
  }
  return {
    ...normalizeThreadPullRequestKey({ host, repository, number: input.number, url }),
    url: canonicalizeGitCafePullRequestUrl(url),
  } satisfies ResolvedTarget;
});

/** Whether a call names a pull request, even incompletely. One that does never gets a default. */
export const namesPullRequest = (input: PullRequestTarget) =>
  input.url !== undefined ||
  input.repository !== undefined ||
  input.number !== undefined ||
  input.host !== undefined;

/** The PR of the thread's branch, for a call that names none. */
export const resolveBranchTarget = Effect.fn("PullRequestsToolkit.resolveBranchTarget")(function* <
  E,
>(
  thread: OrchestrationV2ThreadShell,
  project: OrchestrationProjectShell | undefined,
  readSummary: (ref: PullRequestRef) => Effect.Effect<PullRequestSummary, E>,
) {
  // Status sync sets branchPullRequest later, so a PR this thread just opened counts too,
  // unless it is another branch's.
  const opened =
    thread.branchPullRequest == null
      ? threadPullRequestsOf(thread).findLast(
          (link) =>
            link.source === "created" &&
            (link.snapshot === null || link.snapshot.headBranch === thread.branch),
        )
      : undefined;
  const known = thread.branchPullRequest ?? opened;
  if (known === undefined) return yield* new PullRequestBranchHasNoneError();
  // Its own URL names its host, which a project without a recognised remote cannot.
  const target = yield* resolveTarget(
    { url: known.url, repository: known.repository, number: known.number },
    project,
  );
  if (opened !== undefined && opened.snapshot === null) {
    // Not synced yet, so only the host knows which branch it was opened from.
    const summary = yield* readSummary({
      projectId: thread.projectId,
      host: target.host,
      repository: target.repository,
      number: target.number,
    });
    if (summary.headBranch !== thread.branch) return yield* new PullRequestBranchHasNoneError();
  }
  return target;
});
