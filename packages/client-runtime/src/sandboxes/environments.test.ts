import { describe, expect, it } from "@effect/vitest";
import type { AgentctlSandbox } from "@t3tools/contracts/agentctl";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import {
  BearerConnectionCredential,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  SshConnectionTarget,
  type NetworkStatus,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { isDirectUploadConnection } from "../connection/routes.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import {
  SANDBOX_ID_TAKEN,
  SandboxEnvironments,
  layer as sandboxEnvironmentsLayer,
  reachedSandboxes,
  sandboxConnectionId,
  sandboxForTarget,
  sandboxRegistration,
  sandboxRoute,
  watchSandboxEnvironments,
} from "./environments.ts";

const HOST = EnvironmentId.make("host-env");
const SANDBOX = EnvironmentId.make("sandbox-env");

const sandbox: AgentctlSandbox & { readonly environmentId: EnvironmentId } = {
  name: "worker-1",
  phase: "ready",
  detail: null,
  since: null,
  cpu: null,
  memory: null,
  disk: null,
  network: null,
  sshAccess: true,
  environmentId: SANDBOX,
  settingsSeeded: false,
  harnesses: [],
  workingDirectory: "/home/agent/code",
  connectError: null,
  action: null,
  actionError: null,
  manifestPath: null,
  variant: null,
};

describe("Sandbox environments", () => {
  it("reaches a Sandbox below its host's address, however the client reaches the host", () => {
    expect(sandboxRoute("http://100.64.0.7:3773/", "worker-1")).toEqual({
      httpBaseUrl: "http://100.64.0.7:3773/sandbox/worker-1/",
      wsBaseUrl: "ws://100.64.0.7:3773/sandbox/worker-1/",
    });
    expect(sandboxRoute("https://machine.tailnet.ts.net/", "worker-1").wsBaseUrl).toBe(
      "wss://machine.tailnet.ts.net/sandbox/worker-1/",
    );
  });

  it("registers a Sandbox as a bearer environment that names its host", () => {
    const register = (hostHttpBaseUrl: string) =>
      sandboxRegistration({
        hostEnvironmentId: HOST,
        hostLabel: "desktop",
        hostHttpBaseUrl,
        sandbox,
        token: "sandbox-token",
      });
    const registration = register("http://192.168.1.20:3773/");
    expect(registration.target.environmentId).toBe(SANDBOX);
    // Another host can have a Sandbox of the same name.
    expect(registration.target.label).toBe("worker-1 (desktop)");
    expect(registration.profile.httpBaseUrl).toBe("http://192.168.1.20:3773/sandbox/worker-1/");
    expect(registration.credential).toEqual(
      new BearerConnectionCredential({ token: "sandbox-token" }),
    );
    expect(sandboxForTarget(registration.target)).toEqual({
      hostEnvironmentId: HOST,
      name: "worker-1",
    });
    // Even a direct connection to the host reaches the Sandbox through its relay.
    for (const host of ["http://127.0.0.1:3773/", "https://desk.tail1234.ts.net/"]) {
      const { target, profile } = register(host);
      expect(isDirectUploadConnection({ target, httpBaseUrl: profile.httpBaseUrl })).toBe(false);
    }
  });

  it("does not take other environments for Sandboxes", () => {
    expect(
      sandboxForTarget(
        new BearerConnectionTarget({
          environmentId: SANDBOX,
          label: "laptop",
          connectionId: "bearer:sandbox-env:http://192.168.1.20:3773",
        }),
      ),
    ).toBeNull();
    expect(
      sandboxForTarget(
        new SshConnectionTarget({
          environmentId: SANDBOX,
          label: "worker-1",
          connectionId: sandboxConnectionId(HOST, "worker-1", SANDBOX),
        }),
      ),
    ).toBeNull();
  });

  it("makes every Sandbox it has reached an environment, running or not", () => {
    const reached = reachedSandboxes([
      sandbox,
      { ...sandbox, name: "stopped", phase: "stopped" },
      { ...sandbox, name: "new", environmentId: null },
    ]);
    expect(reached.map((candidate) => candidate.name)).toEqual(["worker-1", "stopped"]);
  });

  it("lets go of a Sandbox as soon as it is being deleted", () => {
    const reached = reachedSandboxes([
      { ...sandbox, name: "deleting", action: "deleting" },
      { ...sandbox, name: "terminating", phase: "terminating" },
      { ...sandbox, name: "stopping", action: "stopping" },
    ]);
    expect(reached.map((candidate) => candidate.name)).toEqual(["stopping"]);
  });

  it("gives a recreated Sandbox a connection of its own", () => {
    expect(sandboxConnectionId(HOST, "worker-1", SANDBOX)).not.toBe(
      sandboxConnectionId(HOST, "worker-1", EnvironmentId.make("recreated")),
    );
  });
});

const connectionState = (
  phase: "connected" | "blocked",
  attempt = 1,
): SupervisorConnectionState => ({
  desired: true,
  network: "online",
  phase,
  stage: null,
  attempt,
  generation: 1,
  lastFailure:
    phase === "blocked"
      ? new ConnectionBlockedError({ reason: "authentication", detail: "Session expired." })
      : null,
  retryAt: null,
  refusedRouteIds: [],
});

describe("Sandbox environment watcher", () => {
  it.effect("pairs again each time the Sandbox turns its session down", () =>
    Effect.gen(function* () {
      const connectionId = sandboxConnectionId(HOST, sandbox.name, SANDBOX);
      const stored = new Map<string, ConnectionCredential>([
        [connectionId, new BearerConnectionCredential({ token: "expired-token" })],
      ]);
      const state = yield* SubscriptionRef.make(connectionState("blocked"));
      let pairings = 0;
      let issued = 0;
      const registry = Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
        // Only its keys are read.
        entries: yield* SubscriptionRef.make(
          new Map([[HOST, {} as ConnectionCatalogEntry]]) as ReadonlyMap<
            EnvironmentId,
            ConnectionCatalogEntry
          >,
        ),
        networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
        followStream: <A>() =>
          Stream.concat(
            Stream.make({
              snapshot: {
                status: "available",
                error: null,
                sandboxes: [sandbox],
                homeDirectory: "/",
              },
              httpBaseUrl: "http://192.168.1.20:3773/",
            } as A),
            Stream.never,
          ),
        run: <A>() =>
          Effect.sync(() => {
            pairings += 1;
            return { environmentId: SANDBOX, pairingToken: `code-${pairings}` } as A;
          }),
        state: () => SubscriptionRef.get(state),
        stateChanges: () => SubscriptionRef.changes(state),
        retryNow: () => Effect.void,
      });
      const fetchToken: typeof globalThis.fetch = () => {
        issued += 1;
        return Promise.resolve(
          Response.json({
            access_token: `token-${issued}`,
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "orchestration:read",
          }),
        );
      };
      const tokenRegistered = (token: string) =>
        Effect.flatMap(SandboxEnvironments, (environments) =>
          SubscriptionRef.changes(environments.registrations).pipe(
            Stream.filter((registrations) =>
              registrations.some(
                (registration) =>
                  registration.credential._tag === "BearerConnectionCredential" &&
                  registration.credential.token === token,
              ),
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          ),
        );

      yield* Effect.gen(function* () {
        yield* Effect.forkChild(watchSandboxEnvironments());
        yield* tokenRegistered("token-1");
        // The new session works, until it too runs out.
        yield* SubscriptionRef.set(state, connectionState("connected", 2));
        yield* SubscriptionRef.set(state, connectionState("blocked", 3));
        yield* tokenRegistered("token-2");
        expect(pairings).toBe(2);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            sandboxEnvironmentsLayer,
            registry,
            Layer.succeed(
              ConnectionCredentialStore.ConnectionCredentialStore,
              ConnectionCredentialStore.make({
                get: (id) => Effect.succeed(Option.fromNullishOr(stored.get(id))),
                put: (id, credential) => Effect.sync(() => void stored.set(id, credential)),
                remove: (id) => Effect.sync(() => void stored.delete(id)),
              }),
            ),
            Layer.succeed(
              ClientCapabilities.ClientPresentation,
              ClientCapabilities.ClientPresentation.of({ metadata: {} }),
            ),
            FetchHttpClient.layer.pipe(
              Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchToken)),
            ),
          ),
        ),
      );
    }),
  );
  it.effect("never takes over an environment id another connection holds", () =>
    Effect.gen(function* () {
      const copy = { ...sandbox, name: "copy" };
      const other = { ...sandbox, name: "other", environmentId: EnvironmentId.make("other-env") };
      // Two new Sandboxes from one copied state report one id; the first reached keeps it.
      const twin = { ...other, name: "twin" };
      // Paired before, so none needs a new session.
      const stored = new Map<string, ConnectionCredential>(
        [copy, other, twin].map((each) => [
          sandboxConnectionId(HOST, each.name, each.environmentId),
          new BearerConnectionCredential({ token: `${each.name}-token` }),
        ]),
      );
      // A Sandbox made from a copy of a saved environment's state reports that one's id.
      const saved = {
        target: new BearerConnectionTarget({
          environmentId: SANDBOX,
          label: "Build server",
          connectionId: "saved-build-server",
        }),
      } as ConnectionCatalogEntry;
      const state = yield* SubscriptionRef.make(connectionState("connected"));
      const registry = Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
        entries: yield* SubscriptionRef.make(
          new Map([
            [HOST, {} as ConnectionCatalogEntry],
            [SANDBOX, saved],
          ]) as ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>,
        ),
        networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
        followStream: <A>() =>
          Stream.concat(
            Stream.make({
              snapshot: {
                status: "available",
                error: null,
                sandboxes: [copy, other, twin],
                homeDirectory: "/",
              },
              httpBaseUrl: "http://192.168.1.20:3773/",
            } as A),
            Stream.never,
          ),
        state: () => SubscriptionRef.get(state),
        stateChanges: () => SubscriptionRef.changes(state),
        retryNow: () => Effect.void,
      });

      const { registered, published } = yield* Effect.gen(function* () {
        yield* Effect.forkChild(watchSandboxEnvironments());
        const environments = yield* SandboxEnvironments;
        const registered = yield* SubscriptionRef.changes(environments.registrations).pipe(
          Stream.filter((registrations) => registrations.length > 0),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        return {
          registered,
          published: (yield* SubscriptionRef.get(environments.hosts)).get(HOST),
        };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            sandboxEnvironmentsLayer,
            registry,
            Layer.succeed(
              ConnectionCredentialStore.ConnectionCredentialStore,
              ConnectionCredentialStore.make({
                get: (id) => Effect.succeed(Option.fromNullishOr(stored.get(id))),
                put: (id, credential) => Effect.sync(() => void stored.set(id, credential)),
                remove: (id) => Effect.sync(() => void stored.delete(id)),
              }),
            ),
            Layer.succeed(
              ClientCapabilities.ClientPresentation,
              ClientCapabilities.ClientPresentation.of({ metadata: {} }),
            ),
            FetchHttpClient.layer,
          ),
        ),
      );
      expect(registered.map((registration) => registration.target.environmentId)).toEqual([
        other.environmentId,
      ]);
      // Clients set up each Sandbox they see with an id, so the others go out without one.
      expect(
        published?.sandboxes.map(({ name, environmentId, connectError }) => ({
          name,
          environmentId,
          taken: connectError === SANDBOX_ID_TAKEN,
        })),
      ).toEqual([
        { name: "copy", environmentId: null, taken: true },
        { name: "other", environmentId: other.environmentId, taken: false },
        { name: "twin", environmentId: null, taken: true },
      ]);
    }),
  );
  it.effect("leaves a stopped Sandbox's turned-down session until it starts", () =>
    Effect.gen(function* () {
      const connectionId = sandboxConnectionId(HOST, sandbox.name, SANDBOX);
      const stored = new Map<string, ConnectionCredential>([
        [connectionId, new BearerConnectionCredential({ token: "expired-token" })],
      ]);
      let watched = 0;
      const registry = Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
        entries: yield* SubscriptionRef.make(
          new Map([[HOST, {} as ConnectionCatalogEntry]]) as ReadonlyMap<
            EnvironmentId,
            ConnectionCatalogEntry
          >,
        ),
        networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
        followStream: <A>() =>
          Stream.concat(
            Stream.make({
              snapshot: {
                status: "available",
                error: null,
                sandboxes: [{ ...sandbox, phase: "stopped" }],
                homeDirectory: "/",
              },
              httpBaseUrl: "http://192.168.1.20:3773/",
            } as A),
            Stream.never,
          ),
        run: () => Effect.die("A stopped Sandbox cannot pair."),
        state: () => Effect.succeed(connectionState("blocked")),
        stateChanges: () => {
          watched += 1;
          return Stream.make(connectionState("blocked")).pipe(Stream.concat(Stream.never));
        },
        retryNow: () => Effect.void,
      });
      yield* Effect.gen(function* () {
        const environments = yield* SandboxEnvironments;
        yield* Effect.forkChild(watchSandboxEnvironments());
        yield* SubscriptionRef.changes(environments.registrations).pipe(
          Stream.filter((registrations) => registrations.length > 0),
          Stream.runHead,
        );
        yield* TestClock.adjust("1 minute");
        // Watching it would find the old rejection at once, and pair again and again.
        expect(watched).toBe(0);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            sandboxEnvironmentsLayer,
            registry,
            Layer.succeed(
              ConnectionCredentialStore.ConnectionCredentialStore,
              ConnectionCredentialStore.make({
                get: (id) => Effect.succeed(Option.fromNullishOr(stored.get(id))),
                put: (id, credential) => Effect.sync(() => void stored.set(id, credential)),
                remove: (id) => Effect.sync(() => void stored.delete(id)),
              }),
            ),
            Layer.succeed(
              ClientCapabilities.ClientPresentation,
              ClientCapabilities.ClientPresentation.of({ metadata: {} }),
            ),
            FetchHttpClient.layer,
          ),
        ),
      );
    }),
  );
});
