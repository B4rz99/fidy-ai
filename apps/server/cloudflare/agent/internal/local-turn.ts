import { Option, Schema } from "effect";
import { localHostedCatalog } from "../../canonical-operations/operations";
import type { EmailIntake } from "../../ingestion/contract";
import { availableUnderEmailIntake } from "../../ingestion/operations";
import { UserId } from "../../../src/core/identity/contract";
import {
  HostedAgentSessionId,
  TranscriptText,
  TranscriptTurnId,
} from "../../../src/core/agent/contract";

export const Turn = Schema.Struct({
  id: TranscriptTurnId,
  user_id: UserId,
  session_id: HostedAgentSessionId,
  browser_id: Schema.OptionFromNullOr(Schema.String),
  start_ms: Schema.Int,
  deadline_ms: Schema.Int,
  request_text: TranscriptText,
});

export type LocalTurn = typeof Turn.Type;

export const channelAuthority = (
  turn: LocalTurn
): "verified-whatsapp" | "no-verified-whatsapp-authority" =>
  Option.isNone(turn.browser_id) ? "verified-whatsapp" : "no-verified-whatsapp-authority";

export type HostedCatalog = ReturnType<typeof localHostedCatalog>;

export const hostedCatalog = ({
  turn,
  intake,
}: Readonly<{ turn: LocalTurn; intake: EmailIntake }>): HostedCatalog =>
  localHostedCatalog(channelAuthority(turn)).filter(availableUnderEmailIntake(intake));
