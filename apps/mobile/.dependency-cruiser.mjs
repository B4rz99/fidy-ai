export default {
  forbidden: [
    {
      name: "no-cycles",
      severity: "error",
      comment: "App owners and composition must be acyclic.",
      from: {},
      to: { circular: true },
    },
    {
      name: "unresolved",
      severity: "error",
      comment:
        "An unresolved import would escape ownership enforcement; fix its owning declaration or resolution.",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "app-consumes-server-publication",
      severity: "error",
      comment:
        "The app derives from the server's public client declarations, money presentation and native HTTP lifetime owner, never private server implementation.",
      from: { path: "^(src|cli|test)/" },
      to: {
        path: "^\\.\\./server/",
        pathNot:
          "^\\.\\./server/src/(?:client\\.ts|kernel/money\\.pure\\.ts|native-http/runtime\\.ts)$",
      },
    },
    {
      name: "behavior-runs-headlessly",
      severity: "error",
      comment:
        "App behavior runs under Bun without React Native or Expo. Only routes, native composition, UI components (*.tsx) and native adapters (*.adapter.ts) may import them; every other .ts file under src/ is headless.",
      from: {
        path: "^src/",
        pathNot: ["^src/(?:app|native)/", "\\.tsx$", "\\.adapter\\.ts$"],
      },
      to: {
        path: "(?:^|/)node_modules/(?:react|react-native|react-native-[^/]+|@effect/atom-react|victory-native|expo|expo-[^/]+|@expo/[^/]+|@expo-google-fonts/[^/]+)/",
      },
    },
    {
      name: "headless-avoids-tsx",
      severity: "error",
      comment:
        "Headless files render nothing; only routes, native composition, UI components (*.tsx) and native adapters (*.adapter.ts) may import a .tsx module.",
      from: {
        path: "^src/",
        pathNot: ["^src/(?:app|native)/", "\\.tsx$", "\\.adapter\\.ts$"],
      },
      to: { path: "\\.tsx$" },
    },
    {
      name: "headless-avoids-native",
      severity: "error",
      comment:
        "Headless behavior reaches native composition only through the Effect services it owns.",
      from: {
        path: "^src/",
        pathNot: ["^src/(?:app|native)/", "\\.tsx$", "\\.adapter\\.ts$"],
      },
      to: { path: "^src/native/" },
    },
    {
      name: "native-adapters-are-native-only",
      severity: "error",
      comment:
        "A native adapter implements a seam for native composition; only src/native/** imports *.adapter.ts.",
      from: { path: "^(?:src|cli|test)/", pathNot: "^src/native/" },
      to: { path: "\\.adapter\\.ts$" },
    },
    {
      name: "features-are-sealed",
      severity: "error",
      comment: "Features reach each other only through what they deliberately expose.",
      from: { path: "^src/features/([^/]+)/" },
      to: {
        path: "^src/features/",
        pathNot: [
          "^src/features/$1/",
          "^src/features/[^/]+/(?:feature\\.tsx|contract\\.ts|model\\.ts)$",
        ],
      },
    },
    {
      name: "shared-owners-never-import-features",
      severity: "error",
      comment: "Session, transport and UI are shared beneath features and never depend on them.",
      from: { path: "^src/(?:session|transport|ui)/" },
      to: { path: "^src/(?:features|commands|bridge|native|app)/" },
    },
    {
      name: "transport-sits-beneath-session",
      severity: "error",
      comment:
        "Transport owns bearer HTTP policy; session supplies the bearer through BearerSource.",
      from: { path: "^src/transport/" },
      to: { path: "^src/session/" },
    },
    {
      name: "fixture-approval-stays-out-of-the-app",
      severity: "error",
      comment:
        "Development fixtures (*.fixture.ts) never reach a store build; they reach the app only through the command catalog, the development bridge and the headless runtime.",
      from: { path: "^src/", pathNot: "^src/(?:commands/|bridge/|runtime\\.ts$)" },
      to: { path: "\\.fixture\\.ts$" },
    },
    {
      name: "bridge-only-in-development",
      severity: "error",
      comment:
        "The remote bridge exposes financial state, so only the development-gated loader may import it. The one-file exception for src/native/development-bridge.ts is a security containment boundary, not a list of files.",
      from: { path: "^src/", pathNot: "^src/(?:bridge/|native/development-bridge\\.ts$)" },
      to: { path: "^src/bridge/" },
    },
    {
      name: "app-never-imports-the-cli",
      severity: "error",
      comment: "The headless host and its socket protocol stay outside the app bundle.",
      from: { path: "^src/" },
      to: { path: "^cli/" },
    },
    {
      name: "production-never-imports-tests",
      severity: "error",
      comment: "Local fixtures and loopback servers can never enter the app graph.",
      from: { path: "^(src|cli)/" },
      to: { path: "^test/|\\.test(?:-fixture)?\\.ts$" },
    },
    {
      name: "same-directory-import-is-relative",
      severity: "error",
      comment:
        "A neighbouring module was imported through the @/ alias. Same-directory imports are relative (`./name`) so local ownership is visible.",
      from: { path: "^((?:src|cli|test)/|(?:src|cli|test)/.*/)[^/]+$" },
      to: {
        path: "^$1[^/]+$",
        dependencyTypes: ["aliased-tsconfig-paths"],
      },
    },
    {
      name: "cross-directory-import-is-aliased",
      severity: "error",
      comment:
        "A cross-directory app import was written relatively. Crossings into src use the @/ alias so ownership is visible and ../ counting cannot hide it.",
      from: { path: "^((?:src|cli|test)/|(?:src|cli|test)/.*/)[^/]+$" },
      to: {
        path: "^src/",
        pathNot: "^$1[^/]+$",
        dependencyTypesNot: ["aliased"],
      },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.dependencies.json" },
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^dist/" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
    },
  },
};
