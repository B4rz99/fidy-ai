import type { WhatsAppGrant } from "~/shell/consent/contract";
import type { OwnedStatement } from "~/shell/owner-write/contract";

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
