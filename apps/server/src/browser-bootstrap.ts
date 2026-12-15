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
} from "~/browser-transport/declarations";

export { isHttpOrigin } from "~/browser-transport/operations";

export { ResourceLimited } from "~/public-http/declarations";

export { TelemetryTraceId } from "~/observability/trace/declarations";

export { connectionBrowserPaths } from "~/browser-transport/declarations";

export const BrowserBootstrapApi = HttpApi.make("BrowserBootstrapApi").add(BrowserSessionGroup);
