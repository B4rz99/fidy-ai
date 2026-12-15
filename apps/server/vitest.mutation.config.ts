import { mergeConfig } from "vitest/config";
import pure from "./vitest.pure.config";

export default mergeConfig(pure, { test: { isolate: true } });
