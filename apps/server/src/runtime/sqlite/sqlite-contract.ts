import { Context, Data, type Effect } from "effect";

export type MigrationStatement =
  | string
  | Readonly<{ sql: string; bindings: ReadonlyArray<string | number> }>;

export type StoreMigration = Readonly<{
  version: number;
  id: string;
  statements: ReadonlyArray<MigrationStatement>;
}>;

export type StoreHistory = Readonly<{
  owner: "user" | "directory" | "pricing" | "maintenance" | "erasure";
  steps: ReadonlyArray<StoreMigration>;
}>;

export type StoreBaseline = Readonly<{
  markers: ReadonlyArray<
    Readonly<{ owner: string; version: number; id: string; checksum: string; layout: string }>
  >;
  statements: ReadonlyArray<string>;
}>;

export type BaselinedStoreHistory = StoreHistory & Readonly<{ baseline: StoreBaseline }>;

export type StoreReleaseEnvironment = Readonly<{
  CF_VERSION_METADATA: Readonly<{ id: string }>;
  SQLITE_STORE_CAPACITY_BYTES: string;
}>;

export type StoreCapacityEvidence = Readonly<{
  owner: StoreHistory["owner"];
  bytes: number;
  ceilingBytes: number;
  band: "normal" | "warning" | "restricted";
}>;

export class StoreCapacityUnavailable extends Data.TaggedError("StoreCapacityUnavailable") {}

export class StoreCapacity extends Context.Service<
  StoreCapacity,
  {
    readonly measure: Effect.Effect<StoreCapacityEvidence, StoreCapacityUnavailable>;
    readonly observe: Effect.Effect<StoreCapacityEvidence, StoreCapacityUnavailable>;
  }
>()("@fidy/server/runtime/sqlite/sqlite-contract/StoreCapacity") {}

export const storeReadinessUrl = "https://store.invalid/release-readiness";

export const storeTransactionUrl = "https://store.invalid/release-transaction";

export const releaseProbeName = "release-schema-probe-v1";
