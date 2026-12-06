import { TransactionListFeature } from "@/features/transactions/feature";
import { AsyncResult, type Atom } from "effect/reactivity";
import { Option } from "effect";
import type { BrowserSessionObservation } from "@/transport/session-entry";
import type { FidyClient, ProcessingConsentStatus, WebAuthClient } from "@/transport/client";
import { workspaceMetadataInitialValue } from "@/transport/workspace-query";
import { ProviderLinkPrompt } from "@/features/provider-link/feature";
import { WhatsAppConnectionPrompt } from "@/features/whatsapp-connection/feature";
import { initialConsentObservation, initialTransactionConsent } from "@/session/transaction-entry";

export const initialApplicationValues = ({
  apiClient,
  webAuthClient,
  initial,
}: Readonly<{
  apiClient: FidyClient;
  webAuthClient: WebAuthClient;
  initial: BrowserSessionObservation;
}>): ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]> => {
  if (Option.isNone(initial.initial)) return [];
  const context = initial.initial.value;
  const values: Array<readonly [Atom.Atom<unknown>, unknown]> = [];

  if (context.status === "Granted") {
    values.push(
      workspaceMetadataInitialValue({
        client: apiClient,
        value: context.profile,
        timestamp: initial.receivedAt,
      })
    );
    values.push(ProviderLinkPrompt.initialValue(context.providerCredential));
    values.push(WhatsAppConnectionPrompt.initialValue(context.whatsapp));

    if (Option.isSome(context.transactions)) {
      const page = context.transactions.value;
      values.push(
        TransactionListFeature.initialValue({
          client: apiClient,
          page,
          timestamp: initial.receivedAt,
        })
      );
    }
  }

  {
    const status: ProcessingConsentStatus =
      context.status === "Granted" ? { status: "Granted", withdrawal: null } : context;

    values.push([
      initialConsentObservation(webAuthClient),
      Option.some(AsyncResult.success(status, { timestamp: initial.receivedAt })),
    ]);
    values.push([initialTransactionConsent, Option.some(initial.receivedAt)]);
  }

  return values;
};
