import { afterAll, afterEach } from "vitest";
import { confineTestEgress, requireLocalRuntime } from "./egress-guard";

await confineTestEgress();

afterEach(requireLocalRuntime);

afterAll(requireLocalRuntime);
