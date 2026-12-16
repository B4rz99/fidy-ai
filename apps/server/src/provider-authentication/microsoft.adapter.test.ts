import { afterAll, beforeAll } from "vitest";
import {
  closeSharedNativeRuntimes,
  nativeBrowserPlatform,
  warmSharedNativeRuntime,
} from "~/test-support/user-store.test-fixture";
import {
  nativeProviderBrowserGuards,
  nativeProviderRefusals,
  nativeProviderRollback,
} from "./native-provider.test-fixture";

beforeAll(nativeBrowserPlatform.pipe(warmSharedNativeRuntime({})));

afterAll(closeSharedNativeRuntimes);

nativeProviderBrowserGuards("microsoft");

nativeProviderRefusals("microsoft");

nativeProviderRollback("microsoft");
