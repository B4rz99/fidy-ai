import { browserHostedPaths } from "~/agent/internal/local-hosted";

export { browserHosted as handleLocalHosted } from "~/agent/internal/local-hosted";

export {
  inspectTurns as repairLocalHostedAlarm,
  recoverTurns as recoverLocalHosted,
} from "~/agent/internal/local-recovery";

export {
  hostedDocument as admitLocalHostedDocument,
  hostedText as acceptLocalHostedText,
} from "~/agent/internal/local-whatsapp";

export { type TurnSettlement, makeTurnSettlement } from "~/agent/internal/turn-settlement";

export { offerChannel as offerLocalHostedReply } from "~/agent/internal/local-channel-delivery";

export const isLocalHostedPath = (path: string): boolean => browserHostedPaths.includes(path);
