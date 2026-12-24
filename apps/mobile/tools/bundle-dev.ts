#!/usr/bin/env bun

import { BunRuntime } from "@effect/platform-bun";
import { Console, Effect, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

const Platform = Schema.Literals(["ios", "android"]);

const DevelopmentManifest = Schema.Struct({
  launchAsset: Schema.Struct({ url: Schema.String }),
});

const metro = "http://127.0.0.1:8081/";

const bundle = Effect.fn("bundleDev")(function* (platform: typeof Platform.Type) {
  const client = yield* HttpClient.HttpClient;

  const { launchAsset } = yield* client
    .get(metro, { headers: { "expo-platform": platform, accept: "application/json" } })
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(DevelopmentManifest))
    );

  const asset = new URL(launchAsset.url);

  const response = yield* client
    .get(new URL(asset.pathname + asset.search, metro))
    .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

  yield* Stream.runDrain(response.stream);
  yield* Console.log(`${platform}: Metro bundled the development client's entry`);
});

Schema.decodeUnknownEffect(Platform)(Bun.argv[2]).pipe(
  Effect.flatMap(bundle),
  Effect.provide(FetchHttpClient.layer),
  BunRuntime.runMain
);
