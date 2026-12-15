import { expect, it } from "vitest";
import { cloudflareTestShards } from "./test-shards";

const file = (name: string): string => `src/${name}.test.ts`;

const serverFile = (name: string): string => `${name}.test.ts`;

it("separates the two slowest suites and fills spare capacity with smaller suites", () => {
  const transactions = serverFile("src/transactions/transactions.adapter");
  const statements = serverFile("src/dashboard/user-store.adapter");
  const dashboard = serverFile("src/email-authentication/native-replacement.adapter");
  const pats = serverFile("src/categories/keyword-rules.adapter");
  expect(
    cloudflareTestShards({
      files: [pats, dashboard, statements, transactions],
      count: 2,
    })
  ).toEqual([[transactions], [statements, dashboard, pats]]);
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
