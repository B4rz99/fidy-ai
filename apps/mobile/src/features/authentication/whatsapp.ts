import {
  type StartedBrowserLoginPairing,
  browserLoginApprovalMessage,
  browserLoginPairingLifetime,
  fidyWhatsAppUrl,
} from "@fidy/server/client";
import { Context, DateTime, Duration, type Effect } from "effect";
import type { NativeActionFailed } from "./contract";

export const approvalMessageUrl = (publicCode: StartedBrowserLoginPairing["publicCode"]): string =>
  `${fidyWhatsAppUrl}?text=${encodeURIComponent(browserLoginApprovalMessage(publicCode))}`;

const twoDigits = (value: number): string => String(value).padStart(2, "0");

export const validityLeft = ({
  expiresAt,
  now,
}: Readonly<{ expiresAt: DateTime.Utc; now: DateTime.Utc }>): string => {
  const secondsLeft = Math.min(
    Duration.toSeconds(browserLoginPairingLifetime),
    Math.max(0, Math.ceil(now.pipe(DateTime.distance(expiresAt), Duration.toSeconds)))
  );

  const { minutes, seconds } = Duration.parts(Duration.seconds(secondsLeft));

  return `${twoDigits(minutes)}:${twoDigits(seconds)}`;
};

export class WhatsApp extends Context.Service<
  WhatsApp,
  { readonly open: (url: string) => Effect.Effect<void, NativeActionFailed> }
>()("@fidy/mobile/features/authentication/whatsapp") {}
