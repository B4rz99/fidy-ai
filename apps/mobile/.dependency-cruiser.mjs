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
          "^\\.\\./server/src/(?:client\\.ts|core/_shared/money\\.ts|kernel/money\\.pure\\.ts|shell/native-http/runtime\\.ts|native-http/runtime\\.ts)$",
      },
    },
    {
      name: "behavior-runs-headlessly",
      severity: "error",
      comment:
        "App behavior runs under Bun without React Native or Expo; only routes, native adapters, UI components and feature screens may import them. The UI value modules that behavior imports stay headless too.",
      from: {
        path: "^src/",
        pathNot:
          "^src/(?:app|native)/|^src/ui/(?!(?:tokens|category-tone)\\.ts$)|(?:screen|feature)\\.tsx$",
      },
      to: {
        path: "(?:^|/)node_modules/(?:react|react-native|react-native-[^/]+|@effect/atom-react|victory-native|expo|expo-[^/]+|@expo/[^/]+|@expo-google-fonts/[^/]+)/",
      },
    },
    {
      name: "behavior-avoids-ui-components",
      severity: "error",
      comment:
        "UI components and hooks render through React Native, so headless behavior uses only the UI value modules: tokens and tones.",
      from: { path: "^src/", pathNot: "^src/(?:app|native|ui)/|(?:screen|feature)\\.tsx$" },
      to: { path: "^src/ui/", pathNot: "^src/ui/(?:tokens|category-tone)\\.ts$" },
    },
    {
      name: "behavior-avoids-native-adapters",
      severity: "error",
      comment:
        "Native adapters wrap React Native and Expo, so headless behavior reaches them only through the Effect services it owns.",
      from: { path: "^src/", pathNot: "^src/(?:app|native|ui)/|(?:screen|feature)\\.tsx$" },
      to: { path: "^src/native/" },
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
        "Fixture login approval reaches the app only through the command catalog, the development bridge and the headless runtime.",
      from: { path: "^src/", pathNot: "^src/(?:commands/|bridge/|runtime\\.ts$)" },
      to: { path: "^src/commands/(?:login-approval|provider-sheet)\\.ts$" },
    },
    {
      name: "bridge-only-in-development",
      severity: "error",
      comment:
        "The remote bridge exposes financial state, so only the development-gated loader may import it.",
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
