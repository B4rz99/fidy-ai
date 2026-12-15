import { browserHostedPaths } from "./internal/local-hosted";

export { browserHosted as handleLocalHosted } from "./internal/local-hosted";

export {
  inspectTurns as repairLocalHostedAlarm,
  recoverTurns as recoverLocalHosted,
} from "./internal/local-recovery";

export {
  hostedDocument as admitLocalHostedDocument,
  hostedText as acceptLocalHostedText,
} from "./internal/local-whatsapp";

export { offerChannel as offerLocalHostedReply } from "./internal/local-channel-delivery";

export const isLocalHostedPath = (path: string): boolean => browserHostedPaths.includes(path);
