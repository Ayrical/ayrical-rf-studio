import type { ItmNativeCommandError, ItmPointToPointResult } from "@ayrical-rf/rf-core";

export type ItmReply =
  | { schemaVersion: 1; ok: true; result: ItmPointToPointResult }
  | { schemaVersion: 1; ok: false; error: ItmNativeCommandError };
