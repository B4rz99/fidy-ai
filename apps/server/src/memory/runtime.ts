import { operationCatalog } from "~/shell/api";
import { matchesRouteTemplate } from "~/shell/public-http/operations";
import { memoryOperationIds } from "./declarations";

const routes = memoryOperationIds.map((id) => {
  const operation = operationCatalog.byId.get(id);

  if (operation === undefined) throw new Error(`Missing canonical operation ${id}`);

  return operation;
});

export const ownsMemoryPath = (path: string): boolean =>
  routes.some((operation) => matchesRouteTemplate({ template: operation.route, path }));
