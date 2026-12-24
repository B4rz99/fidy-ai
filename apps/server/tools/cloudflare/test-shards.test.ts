import { expect, it } from "vitest";
import { cloudflareTestShards } from "./test-shards";

const file = (name: string): string => `src/${name}.test.ts`;

const serverFile = (name: string): string => `${name}.test.ts`;

it("separates the two slowest suites and fills spare capacity with smaller suites", () => {
  const transactions = serverFile("src/transactions/transactions.adapter");
  const recovery = serverFile("src/subscription/cancellation-recovery.adapter");
  const grants = serverFile("src/oauth-agents/native-grant.adapter");
  const memory = serverFile("src/memory/memory.adapter");
  expect(
    cloudflareTestShards({
      files: [memory, grants, recovery, transactions],
      count: 2,
    })
  ).toEqual([[transactions], [recovery, grants, memory]]);
});

it("assigns new and measured files exactly once regardless of discovery order", () => {
  const files = [
    file("new-feature"),
    serverFile("src/transactions/transactions.adapter"),
    file("another-feature"),
  ];

  for (const count of [1, 2, 3, 4, 8, 12]) {
    const shards = cloudflareTestShards({ files, count });
    expect(shards).toHaveLength(count);
    expect(shards).toEqual(cloudflareTestShards({ files: [...files].reverse(), count }));
    expect(shards.flat().sort()).toEqual([...files].sort());
  }
});

it("orders the entire discovered suite longest-first when only one shard is requested", () => {
  const transactions = serverFile("src/transactions/transactions.adapter");
  const files = [file("new-feature"), transactions];
  const shards = cloudflareTestShards({ files, count: 1 });
  expect(shards).toHaveLength(1);
  expect(shards.flat()).toEqual([transactions, file("new-feature")]);
});
