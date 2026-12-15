import { StartedBrowserLoginPairing } from "@fidy/server/client";
import { Schema } from "effect";
import { AppCommand, AppState } from "../commands/catalog";
import { FixtureName } from "../commands/login-approval.fixture";
import { SessionFailureReason } from "../session/contract";

export const bridgePort = 4178;

export const BridgeReply = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), state: AppState }),
  Schema.Struct({ ok: Schema.Literal(false), error: SessionFailureReason }),
]);

export type BridgeReply = typeof BridgeReply.Type;

export const Run = Schema.TaggedStruct("Run", { command: AppCommand });

export const Approval = Schema.TaggedStruct("Approval", { approved: Schema.Boolean });

export const ToApp = Schema.Union([Run, Approval]);

export type ToApp = typeof ToApp.Type;

export const Approve = Schema.TaggedStruct("Approve", {
  publicCode: StartedBrowserLoginPairing.fields.publicCode,
  as: FixtureName,
});

export const Reply = Schema.TaggedStruct("Reply", { reply: BridgeReply });

export const FromApp = Schema.Union([Approve, Reply]);

export type FromApp = typeof FromApp.Type;

export const ToAppFrame = Schema.fromJsonString(ToApp);

export const FromAppFrame = Schema.fromJsonString(FromApp);
