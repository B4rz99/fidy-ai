import { confineTestEgress, requireLocalRuntime } from "./egress-guard";

export const setup = (): Promise<() => Promise<void>> =>
  confineTestEgress().then(() => requireLocalRuntime);
