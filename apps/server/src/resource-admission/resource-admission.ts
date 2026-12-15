export const noticeSendSpend = { phase: "noticeSend", units: 1 } as const;

export {
  chargeProvider as chargeLocalProvider,
  reserveSharedProvider as reserveSharedProviderSpend,
  sharedProviderRequest as admitSharedProvider,
} from "~/resource-admission/internal/provider-allowance";
