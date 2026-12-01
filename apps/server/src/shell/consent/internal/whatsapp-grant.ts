import type { PendingConsentExchangeId } from "~/core/consent/contract";
import type { UserId } from "~/core/identity/contract";
import type { WhatsAppProviderMessageId } from "~/core/provider-evidence/contract";
import type { OwnedStatement } from "~/shell/owner-write/contract";

export type WhatsAppGrant = Readonly<{
  record: "processing_grant" | "whatsapp_grant";
  user: UserId;
  exchange: PendingConsentExchangeId;
  disclosure: string;
  disclosureMessage: WhatsAppProviderMessageId;
  decisionMessage: WhatsAppProviderMessageId;
  decidedAt: number;
  receivedAt: number;
}>;

export const whatsappGrantStatement = (grant: WhatsAppGrant): OwnedStatement => ({
  sql: "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms,disclosure_json,disclosure_message_id,decision_message_id,decision_received_at_ms) VALUES(?,?,?,?,?,?,?,?) RETURNING 1",
  params: [
    grant.exchange,
    grant.user,
    grant.record,
    grant.decidedAt,
    grant.disclosure,
    grant.disclosureMessage,
    grant.decisionMessage,
    grant.receivedAt,
  ],
});
