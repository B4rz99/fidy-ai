import { nativeCanonicalOperations } from "../../cloudflare/canonical-operations/operations";
import type { CatalogOperation } from "~/shell/canonical-catalog/contract";

export const nativeMcpCatalog = (): ReadonlyArray<CatalogOperation> =>
  nativeCanonicalOperations().filter(
    ({ id }) => id !== "identity.getCurrentUser" && id !== "identity.updateUserPreferences"
  );
