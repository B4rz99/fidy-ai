import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { RotatedBackupRecoveryCode } from "~/core/recovery/contract";
import {
  AtomicBatchEligible,
  browserOperationPolicy,
  freshWebSessionOnly,
} from "~/shell/canonical-policy/contract";
import { OperationResponse } from "~/shell/public-http/contract";

const rotateBackupRecoveryCode = HttpApiEndpoint.post(
  "rotateBackupRecoveryCode",
  "/recovery/backup-code/rotate",
  { success: OperationResponse(RotatedBackupRecoveryCode) }
)
  .annotate(
    OpenApi.Description,
    "Replace the User's one-time BackupRecoveryCode from a freshly paired browser session and disclose the new code once."
  )
  .annotate(AtomicBatchEligible, false)
  .annotateMerge(
    browserOperationPolicy({
      access: freshWebSessionOnly,
      requiredTier: "free",
      agentConfirmation: "not-required",
      kind: "mutation",
    })
  );

export const RecoveryGroup = HttpApiGroup.make("recovery").add(rotateBackupRecoveryCode);
