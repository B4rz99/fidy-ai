import { nativeCanonicalOperations } from "~/canonical-operations/canonical-operations";
import type { CatalogOperation } from "~/canonical-catalog/declarations";

export const nativeMcpCatalog = (): ReadonlyArray<CatalogOperation> =>
  nativeCanonicalOperations().filter(
    ({ id }) => id !== "identity.getCurrentUser" && id !== "identity.updateUserPreferences"
  );
