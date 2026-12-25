import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type Plugin, type Rolldown, defineConfig, loadEnv } from "vite";
import { Option } from "effect";
import { serverClientBoundary } from "./server-client-boundary.ts";
import { entryModules, entryPreload } from "./entry-preload.ts";

const publicDirectory = (mode: string): string | false => {
  if (mode === "production") return "cloudflare/production";

  return false;
};

const browserTransportModules = [
  "/apps/server/src/browser-transport.ts",
  "/apps/server/src/browser-transport/declarations.ts",
];

const bootstrapModules = [
  "/apps/server/src/browser-transport/operations.ts",
  "/apps/web/src/transport/origin.ts",
  "/apps/web/src/transport/initial-request.ts",
  "/apps/web/src/session/initial-request.ts",
  "/apps/web/src/session/authentication-channel.ts",
];

const bootstrapCodeModule = (id: string): boolean => {
  const path = id.replaceAll("\\", "/").replace(/\?.*$/u, "");

  return (
    bootstrapModules.some((suffix) => path.endsWith(suffix)) ||
    /\/apps\/web\/src\/(?:main\.tsx|app\/(?:mount|entry-code|agent-code|provider-return)\.tsx?|features\/(?!provider-link\/|whatsapp-connection\/)[^/]+\/code\.ts)$/u.test(
      path
    )
  );
};

const sharedRuntimeModule = (id: string): boolean => {
  const path = id.replaceAll("\\", "/").replace(/\?.*$/u, "");

  if ([...bootstrapModules, ...browserTransportModules].some((suffix) => path.endsWith(suffix))) {
    return false;
  }

  return /\/apps\/server\/src\/|node_modules\/(?:effect|@effect|react|react-dom|scheduler|use-sync-external-store|@tanstack\/(?:react-router|router-core|history|react-store|store))\//u.test(
    path
  );
};

const sharedPresentationModule = (id: string): boolean => {
  const path = id.replaceAll("\\", "/").replace(/\?.*$/u, "");

  if (
    bootstrapModules.some((suffix) => path.endsWith(suffix)) ||
    /node_modules\/@base-ui\/react\/combobox\//u.test(path) ||
    /\/apps\/web\/src\/transport\/wompi-/u.test(path) ||
    /\/apps\/web\/src\/ui\/components\/(?:calendar|chart|dashboard-chart|ai-elements|chat-content|subscription-|searchable-choice-dropdown|amount-input)/u.test(
      path
    )
  ) {
    return false;
  }

  return (
    /node_modules\/(?:@base-ui|@floating-ui|@hugeicons|clsx|class-variance-authority|tailwind-merge)\//u.test(
      path
    ) ||
    path.endsWith("/apps/web/src/ui/class-names.ts") ||
    /\/apps\/web\/src\/(?:ui\/components|transport|session|browser)\//u.test(path)
  );
};

const loginRoots = [...entryModules, "/src/app/login-page.tsx"].map((path) =>
  Bun.fileURLToPath(new URL(`.${path}`, import.meta.url))
);

const loginModules = (graph: Rolldown.ChunkingContext): ReadonlySet<string> => {
  const reached = new Set(loginRoots);

  for (const id of reached) {
    for (const imported of graph.getModuleInfo(id)?.importedIds ?? []) reached.add(imported);
  }

  return reached;
};

const splitAtLogin = (
  loginChunk: string,
  workspaceChunk: string
): ((id: string, graph: Rolldown.ChunkingContext) => string) => {
  let login = Option.none<ReadonlySet<string>>();

  return (id, graph) => {
    const modules = Option.getOrElse(login, () => loginModules(graph));
    login = Option.some(modules);

    return modules.has(id) ? loginChunk : workspaceChunk;
  };
};

const installedPreconnect = (enabled: boolean): Plugin => ({
  name: "installed-host-preconnect",
  transformIndexHtml: {
    order: "pre",
    handler: (html): string =>
      enabled ? html.replace(/\s*<link rel="preconnect"[^>]+>/u, "") : html,
  },
});

export default defineConfig(({ mode }) => ({
  plugins: [
    serverClientBoundary(),
    react(),
    tailwindcss(),
    entryPreload(),
    installedPreconnect(
      loadEnv(mode, Bun.fileURLToPath(new URL("./", import.meta.url))).VITE_API_ORIGIN ===
        "installed"
    ),
  ],
  publicDir: publicDirectory(mode),
  build: {
    rolldownOptions: {
      preserveEntrySignatures: false,
      output: {
        codeSplitting: {
          groups: [
            {
              name: "bootstrap-code",
              minShareCount: 1,
              includeDependenciesRecursively: false,
              test: bootstrapCodeModule,
            },
            {
              name: (id): string =>
                `${/\/features\/([^/]+)\//u.exec(id)?.[1] ?? "screen"}-interactions`,
              minShareCount: 1,
              includeDependenciesRecursively: false,
              test: /\/features\/(?:transactions\/(?:capture|detail|bulk-correction)|budgets\/editor|recurring\/(?:details|lifecycle|transaction-link|create-plan|creation-result|plan-form)|subscription\/(?:payment-details|daviplata-form|enrollment-controls|enrollment-decisions))\.tsx?$/u,
            },
            {
              name: splitAtLogin("react-ui", "workspace-react-ui"),
              test: /node_modules\/(?:react|react-dom|scheduler|use-sync-external-store|@floating-ui|@base-ui)\/(?!react\/combobox\/)/u,
            },
            {
              name: splitAtLogin("shared-presentation", "workspace-presentation"),
              minShareCount: 2,
              includeDependenciesRecursively: false,
              test: sharedPresentationModule,
            },
            {
              name: "shared-runtime",
              minShareCount: 1,
              includeDependenciesRecursively: false,
              test: sharedRuntimeModule,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": Bun.fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
}));
