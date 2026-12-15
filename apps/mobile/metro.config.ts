import { getDefaultConfig } from "expo/metro-config";

const defaults = getDefaultConfig(import.meta.dirname);

type Resolver = NonNullable<typeof defaults.resolver.resolveRequest>;

const serverSource = new URL("../server/src/", import.meta.url).pathname;

const serverAlias = "~/";

const resolveServerAlias: Resolver = (context, moduleName, platform) =>
  context.resolveRequest(
    context,
    moduleName.startsWith(serverAlias) && context.originModulePath.startsWith(serverSource)
      ? `${serverSource}${moduleName.slice(serverAlias.length)}`
      : moduleName,
    platform
  );

export default {
  ...defaults,
  resolver: { ...defaults.resolver, resolveRequest: resolveServerAlias },
};
