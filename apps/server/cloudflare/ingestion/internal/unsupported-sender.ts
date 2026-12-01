import { Effect, Schema } from "effect";
import { TranscriptText } from "../../../src/core/agent/contract";
import { Sha256Digest } from "../../../src/core/consent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { stageNotice } from "../../whatsapp/operations";
import { gmailForwardingGuide } from "./manual-forward-reply";

const unsupportedSender = TranscriptText.make(
  "Recibí el correo que reenviaste, pero todavía no reconozco correos de ese remitente, así que no lo guardé. Consulta los bancos compatibles en " +
    gmailForwardingGuide
);

export const explainUnsupportedSender = Effect.fn(function* (
  input: Readonly<{ user: UserId; digest: string; storage: DurableObjectStorage }>
) {
  const digest = yield* Schema.decodeEffect(Sha256Digest)(input.digest);

  yield* withStoreCapacity("growth")(
    stageNotice(
      input.user,
      Notice.cases.UnsupportedSender.make({ digest, text: unsupportedSender }),
      input.storage
    )
  );
});
