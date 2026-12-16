import { afterAll, afterEach } from "vitest";
import { confineTestEgress, requireLocalRuntime } from "./local-runtime";

confineTestEgress();

afterEach(requireLocalRuntime);

afterAll(requireLocalRuntime);
