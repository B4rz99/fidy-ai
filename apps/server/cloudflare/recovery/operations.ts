import {
  recoverRotations as nativeRecoverRotations,
  repairRecoveryAlarm as nativeRepairRecoveryAlarm,
  rotateLocalRecovery as nativeRotateLocalRecovery,
} from "./internal/local-rotation";
import {
  expireSupportCases as nativeExpireSupportCases,
  localSupportApproval as nativeLocalSupportApproval,
  repairSupportRetention as nativeRepairSupportRetention,
} from "./internal/local-support";

import { Hex } from "effect/encoding";
import {
  type UserStoreBindings,
  directoryName,
  supportAdmissionUrl,
  supportApprovalUrl,
} from "../directory/contract";
import { Effect, Option } from "effect";
import { type OwnedStatement } from "../../src/shell/owner-write/contract";
import { type SupportAccessConfiguration } from "./contract";
import { accessSigningKeysOutboundHttp } from "../../src/shell/outbound-http/operations";
import { handleSupportProof } from "./internal/support-recovery";
import {
  recoveryCodeDigest as nativeRecoveryCodeDigest,
  sampleRecoveryCode as nativeSampleRecoveryCode,
} from "./internal/material";

export const retainedRecoveryPairingsQuery = (): OwnedStatement => ({
  sql: "SELECT pairing_id AS pairingId FROM support_recovery_cases",
  params: [],
});

export const installBackupRecoveryCode = (
  input: Readonly<{ user: string; digest: Uint8Array; createdAt: number }>
): OwnedStatement => ({
  sql: "INSERT INTO backup_recovery_credentials(user_id,code_digest,created_at_ms,revision) SELECT ?,?,?,1 WHERE NOT EXISTS(SELECT 1 FROM backup_recovery_credentials WHERE user_id=?) AND NOT EXISTS(SELECT 1 FROM erasure_requests) RETURNING 1",
  params: [input.user, input.digest, input.createdAt, input.user],
});

export const backupRecoveryCodeQuery = (user: string): OwnedStatement => ({
  sql: "SELECT lower(hex(code_digest)) AS digest FROM backup_recovery_credentials WHERE user_id=?",
  params: [user],
});

export const recoveryCodeDigest: typeof nativeRecoveryCodeDigest = (...args) =>
  nativeRecoveryCodeDigest(...args);

export const sampleRecoveryCode: typeof nativeSampleRecoveryCode = (...args) =>
  nativeSampleRecoveryCode(...args);

const limitedStatus = 429;

export const nativeSupportRecovery = Effect.fn(function* (input: {
  request: Request;
  config: SupportAccessConfiguration;
  directory: Option.Option<UserStoreBindings["DIRECTORY"]>;
}) {
  const directory = Option.map(input.directory, (value) => value.getByName(directoryName));

  const post = <Body>(url: string, body: Body): Promise<Response> =>
    Option.isNone(directory)
      ? Promise.resolve(new Response(null, { status: 503 }))
      : directory.value.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

  return yield* handleSupportProof({
    ...input,
    http: yield* accessSigningKeysOutboundHttp(input.config.CLOUDFLARE_ACCESS_ISSUER),
    admit: (operator) =>
      post(supportAdmissionUrl, operator).then((response) => {
        if (response.ok) return "allowed";

        return response.status === limitedStatus ? "limited" : "unavailable";
      }),
    approve: (decision) =>
      post(supportApprovalUrl, {
        operator: decision.operator,
        publicCode: decision.publicCode,
        digest: Hex.encode(decision.codeDigest),
      }),
  });
});

export const repairRecoveryAlarm: typeof nativeRepairRecoveryAlarm = (...args) =>
  nativeRepairRecoveryAlarm(...args);

export const rotateLocalRecovery: typeof nativeRotateLocalRecovery = (...args) =>
  nativeRotateLocalRecovery(...args);

export const recoverRotations: typeof nativeRecoverRotations = (...args) =>
  nativeRecoverRotations(...args);

export const localSupportApproval: typeof nativeLocalSupportApproval = (...args) =>
  nativeLocalSupportApproval(...args);

export const repairSupportRetention: typeof nativeRepairSupportRetention = (...args) =>
  nativeRepairSupportRetention(...args);

export const expireSupportCases: typeof nativeExpireSupportCases = (...args) =>
  nativeExpireSupportCases(...args);
