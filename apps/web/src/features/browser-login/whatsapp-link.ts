import { browserLoginApprovalMessage, fidyWhatsAppUrl } from "@/transport/client";

export const browserLoginPairingWhatsAppUrl = (publicCode: string): string => {
  const destination = new URL(fidyWhatsAppUrl);
  destination.searchParams.set("text", browserLoginApprovalMessage(publicCode));

  return destination.href;
};
