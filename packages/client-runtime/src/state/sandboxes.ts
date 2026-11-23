import type { AgentctlSandbox, AgentctlSandboxesSnapshot } from "@t3tools/contracts/agentctl";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as SandboxEnvironments from "../sandboxes/environments.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

/** A Sandbox and the host whose server manages it. */
export type HostedSandbox = AgentctlSandbox & { readonly hostEnvironmentId: EnvironmentId };

export interface SandboxHost {
  readonly hostEnvironmentId: EnvironmentId;
  readonly snapshot: AgentctlSandboxesSnapshot;
}

const NO_HOSTS: ReadonlyArray<SandboxHost> = [];

export function createSandboxAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | SandboxEnvironments.SandboxEnvironments | R, E>,
) {
  const hostsAtom = runtime.atom(
    Stream.unwrap(
      SandboxEnvironments.SandboxEnvironments.pipe(
        Effect.map((environments) =>
          SubscriptionRef.changes(environments.hosts).pipe(
            Stream.map((hosts): ReadonlyArray<SandboxHost> =>
              [...hosts].map(([hostEnvironmentId, snapshot]) => ({ hostEnvironmentId, snapshot })),
            ),
          ),
        ),
      ),
    ),
    { initialValue: NO_HOSTS },
  );
  /** Every host whose server manages Sandboxes, in the order the client met them. */
  const hostsValueAtom = Atom.make((get) =>
    Option.getOrElse(AsyncResult.value(get(hostsAtom)), () => NO_HOSTS),
  ).pipe(Atom.withLabel("sandboxes:hosts"));
  const sandboxesAtom = Atom.make((get): ReadonlyArray<HostedSandbox> =>
    get(hostsValueAtom).flatMap((host) =>
      host.snapshot.sandboxes.map((sandbox) => ({
        ...sandbox,
        hostEnvironmentId: host.hostEnvironmentId,
      })),
    ),
  ).pipe(Atom.withLabel("sandboxes:all"));
  /** Whether a connected host can reach agentctl, so Sandbox actions are worth offering. */
  const offersSandboxesAtom = Atom.make((get) =>
    get(hostsValueAtom).some((host) => host.snapshot.status === "available"),
  ).pipe(Atom.withLabel("sandboxes:offered"));
  /** Whether Sandboxes come from more than one host, so a Sandbox's name alone may be ambiguous. */
  const severalHostsAtom = Atom.make(
    (get) => get(hostsValueAtom).filter((host) => host.snapshot.sandboxes.length > 0).length > 1,
  ).pipe(Atom.withLabel("sandboxes:several-hosts"));

  /** Changes when this client adds or removes one of a host's manifest folders, from any view. */
  const manifestRootsRevisionAtom = Atom.family((hostEnvironmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`sandboxes:manifest-roots-revision:${hostEnvironmentId}`)),
  );
  const manifestRootsChanged = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) =>
    Effect.sync(() =>
      registry.update(manifestRootsRevisionAtom(environmentId), (revision) => revision + 1),
    );

  const command = <TTag extends Parameters<typeof createEnvironmentRpcCommand>[1]["tag"]>(
    name: string,
    tag: TTag,
  ) => createEnvironmentRpcCommand(runtime, { label: `environment-data:sandboxes:${name}`, tag });

  return {
    hostsValueAtom,
    sandboxesAtom,
    offersSandboxesAtom,
    severalHostsAtom,
    manifestRootsRevisionAtom,
    start: command("start", WS_METHODS.agentctlStartSandbox),
    stop: command("stop", WS_METHODS.agentctlStopSandbox),
    remove: command("delete", WS_METHODS.agentctlDeleteSandbox),
    create: command("create", WS_METHODS.agentctlCreateSandbox),
    markSettingsSeeded: command("mark-settings-seeded", WS_METHODS.agentctlMarkSettingsSeeded),
    listManifests: command("list-manifests", WS_METHODS.agentctlListManifests),
    listManifestRoots: command("list-manifest-roots", WS_METHODS.agentctlListManifestRoots),
    refreshManifestRoots: command(
      "refresh-manifest-roots",
      WS_METHODS.agentctlRefreshManifestRoots,
    ),
    getSettings: command("get-settings", WS_METHODS.agentctlGetSettings),
    addManifestRoot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandboxes:add-manifest-root",
      tag: WS_METHODS.agentctlAddManifestRoot,
      onSuccess: manifestRootsChanged,
    }),
    removeManifestRoot: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:sandboxes:remove-manifest-root",
      tag: WS_METHODS.agentctlRemoveManifestRoot,
      onSuccess: manifestRootsChanged,
    }),
    pullManifestRoots: command("pull-manifest-roots", WS_METHODS.agentctlPullManifestRoots),
  };
}
