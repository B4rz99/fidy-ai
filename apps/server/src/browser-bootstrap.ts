import { HttpApi } from "effect/http-api";
import { BrowserSessionGroup } from "~/web-session/declarations";

export {
  BrowserSessionBinding,
  type BrowserSessionInitialContext,
  type InitialTransactionPage,
} from "~/web-session/declarations";

export {
  browserSessionBindingHeader,
  telemetryTraceHeader,
} from "~/shell/browser-transport/contract";

export { isHttpOrigin } from "~/shell/browser-transport/operations";

export { ResourceLimited } from "~/shell/public-http/contract";

export { TelemetryTraceId } from "~/shell/observability/trace/contract";

export { connectionBrowserPaths } from "~/shell/browser-transport/contract";

export const BrowserBootstrapApi = HttpApi.make("BrowserBootstrapApi").add(BrowserSessionGroup);
