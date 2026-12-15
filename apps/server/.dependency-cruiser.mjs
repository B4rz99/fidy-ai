/** @type {import("dependency-cruiser").IConfiguration} */
export default {
  forbidden: [
    {
      name: "native-composition-root-backedge",
      severity: "error",
      comment:
        "Owner implementations never import Worker entrypoints; roots compose their published interfaces (#615).",
      from: {
        path: "^src/",
        pathNot: [
          "\\.test\\.ts$",
          "^src/(transactions/addressed-read|ingestion/private-email|agent/hosted-alarm|core-http/lost-read|maintenance/native-(monitor|fleet))\\.test-fixture\\.ts$",
          "^src/test-support/(capacity-worker|connection-worker|erasure-worker|login-email-worker|storage-forward-repair|user-clock)\\.test-fixture\\.ts$",
          "^src/workers/(core-worker|public-worker|operational-canary-workflow)\\.ts$",
          "^src/ingestion/email-worker\\.ts$",
          "\\.d\\.mts$",
        ],
      },
      to: {
        path: "^(?:src/workers/(?:core-worker|public-worker|operational-canary-workflow)\\.ts|src/ingestion/email-worker\\.ts)$",
      },
    },
    {
      name: "browser-publication-target",
      severity: "error",
      comment:
        "The explicit browser publications re-publish only owner declarations, pure files, the API assembly and the browser-safe interface modules (#615).",
      from: {
        path: "^src/(client|browser-bootstrap|browser-transport|browser-http)\\.ts$",
      },
      to: {
        path: "^src/",
        pathNot: [
          "^src/[^/]+/.*declarations\\.ts$",
          "^src/[^/]+/.*\\.pure\\.ts$",
          "^src/api\\.ts$",
          "^src/authorization/runtime\\.ts$",
          "^src/canonical-policy/operations\\.ts$",
          "^src/browser-transport/operations\\.ts$",
        ],
      },
    },
    {
      name: "server-imports-browser-publication",
      severity: "error",
      comment:
        "Server slices consume owner interfaces, never the outward browser publication roots (#615).",
      from: {
        path: "^src/(?!workers/|kernel/|test-support/)[^/]+/",
      },
      to: {
        path: "^src/(client|browser-bootstrap|browser-transport|browser-http)\\.ts$",
      },
    },
    {
      name: "pure-imports-no-platform",
      severity: "error",
      comment:
        'A *.pure.ts file imported the platform or an I/O builtin. This holds "pure code is testable without a container": a path-scoped fence would permit platform imports that never touch another slice. Whatever the value is, take it as a parameter and let the slice interface read it.',
      from: {
        path: "^src/.*\\.pure\\.ts$",
      },
      to: {
        path: "(^|.*/)node_modules/@effect/platform|(^|.*/)node_modules/effect/(dist|src)/(http|http-api)(/|$)|^(node:|bun:)|^(fs|http|https|net|os|child_process|stream|dns|tls|timers|cluster|worker_threads)(/|$)",
      },
    },
    {
      name: "provider-callers-import-raw-http",
      severity: "error",
      comment:
        "Provider adapters and native billing adapter tests consume Outbound HTTP instead of raw transport. Native runtime construction may bind its client; type declarations carry no execution authority.",
      from: {
        path: "^src/subscription/(?:.*\\.adapter\\.test\\.ts|declarations\\.ts|operations\\.ts|runtime\\.ts|internal/queries\\.ts|internal/query-sql\\.ts)$|^src/whatsapp/(?:declarations\\.ts|operations\\.ts|runtime\\.ts|internal/(?:insight-template|kapso-client|kapso-failure|kapso-webhook|notice-template|proactivity-template|weekly-question)\\.ts)$",
      },
      to: {
        path: "(^|.*/)node_modules/effect/(dist|src)/http(/|$)",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "api-assembly-imports-beyond-operations",
      severity: "error",
      comment:
        "The canonical API landmark composes only published declaration contracts and its catalog. It cannot acquire execution, registry, provider, storage or runtime authority. Implementations depend on the assembled API, never the reverse (#612).",
      from: {
        path: "^src/api\\.ts$",
      },
      to: {
        path: "^src/",
        pathNot: ["^src/[^/]+/.*declarations\\.ts$"],
      },
    },
    {
      name: "hosted-inference-orchestration-imports-provider",
      severity: "error",
      comment:
        "Agent and Memory orchestration invoke HostedInference; model and tokenizer execution stays behind its budgets and provider-neutral interface.",
      from: {
        path: "^src/(agent|memory)/",
      },
      to: {
        path: "(^|.*/)node_modules/effect/(dist|src)/ai/(index|LanguageModel|Tokenizer)",
        dependencyTypesNot: ["type-only"],
      },
    },
    {
      name: "cycle",
      severity: "error",
      comment:
        "These modules import each other, directly or through a chain. The graph is acyclic (ARCHITECTURE.md §1) — a cycle means two files are one module that has not admitted it yet, and under ESM it also means one of them observes the other half-initialised.",
      from: {
        path: "^(src|scripts|tools)/",
      },
      to: {
        circular: true,
      },
    },
    {
      name: "same-directory-import-is-aliased",
      severity: "error",
      comment:
        "An import of a neighbouring file went through the `~/` alias. Within one directory imports are relative, so a reader sees at a glance that the target is local and a whole directory can move without rewriting its own internals. Use `./name`.",
      from: {
        path: "^(src/|src/.*/)[^/]+$",
      },
      to: {
        path: "^$1[^/]+$",
        dependencyTypes: ["aliased-tsconfig-paths"],
      },
    },
    {
      name: "cross-directory-import-is-relative",
      severity: "error",
      comment:
        "An import that leaves its directory was written relatively. Across directories imports are aliased (`~/transactions/declarations`), so a crossing is visible as one and `../../` never has to be counted. Use the `~/` alias.",
      from: {
        path: "^(src/|src/.*/)[^/]+$",
      },
      to: {
        path: "^src/",
        pathNot: "^$1[^/]+$",
        dependencyTypesNot: ["aliased"],
      },
    },
    {
      name: "barrel-file",
      severity: "error",
      comment:
        "Something imported an index file. Barrels hide where a symbol actually lives, make every importer depend on every re-export, and turn a directory into a cycle waiting to happen. Import the defining module directly.",
      from: {
        path: "^(src|scripts|tools)/",
      },
      to: {
        path: "/index\\.(ts|mts|cts|js|mjs|cjs)$",
        pathNot: "(^|.*/)node_modules/",
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    tsConfig: {
      fileName: "tsconfig.dependencies.json",
    },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
      mainFields: ["module", "main", "types", "typings"],
    },
  },
};
