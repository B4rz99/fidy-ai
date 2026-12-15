import type { TestSpecification, Vitest } from "vitest/node";
import { cloudflareTestShards } from "./test-shards";

const serverRoot = new URL("../../", import.meta.url).pathname.replaceAll("\\", "/");

const serverKey = (file: string): string => {
  const normalized = file.replaceAll("\\", "/");

  return normalized.startsWith(serverRoot) ? normalized.slice(serverRoot.length) : normalized;
};

export class CloudflareTestSequencer {
  private readonly context: Vitest;

  constructor(context: Vitest) {
    this.context = context;
  }

  shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shard = this.context.config.shard;

    if (shard === undefined) return Promise.resolve(files);

    const shards = cloudflareTestShards({
      files: files.map((file) => serverKey(file.moduleId)),
      count: shard.count,
    });

    const selected = new Set(shards[shard.index - 1]);

    return Promise.resolve(files.filter((file) => selected.has(serverKey(file.moduleId))));
  }

  sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const ordered = cloudflareTestShards({
      files: files.map((file) => serverKey(file.moduleId)),
      count: 1,
    }).flat();

    const rank = new Map(ordered.map((moduleId, index) => [moduleId, index]));

    return Promise.resolve(
      [...files].sort(
        (left, right) =>
          (rank.get(serverKey(left.moduleId)) ?? 0) - (rank.get(serverKey(right.moduleId)) ?? 0)
      )
    );
  }
}
