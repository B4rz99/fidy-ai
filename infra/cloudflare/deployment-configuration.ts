import { Data, Result } from "effect";
import {
  contractDigestPattern,
  gitRevisionPattern,
} from "../../apps/server/src/runtime/runtime-contract";

const developmentGitRevision = "0000000000000000000000000000000000000000";

const developmentContractDigest =
  "0000000000000000000000000000000000000000000000000000000000000000";

const zeroValuePattern = /^0+$/u;

export type ReleaseMetadata = {
  readonly contractDigest: string;
  readonly gitRevision: string;
};

type TopologyModeInput = {
  readonly development: boolean;
  readonly stage: string;
};

type DeploymentConfigurationInput = TopologyModeInput & {
  readonly contractDigest: string;
  readonly gitRevision: string;
};

export class InvalidDeploymentConfiguration extends Data.TaggedError(
  "InvalidDeploymentConfiguration"
)<{
  readonly reason: "invalid_release_metadata" | "unsupported_remote_stage";
}> {}

export type StateBackend = "cloudflare" | "local" | "memory";

export const resolveStateBackend = (input: TopologyModeInput): StateBackend => {
  if (input.development) return "local";

  return input.stage === "production" ? "cloudflare" : "memory";
};

export const resolveTopologyMode = (
  input: TopologyModeInput
): Result.Result<"development" | "production", InvalidDeploymentConfiguration> => {
  if (input.development) return Result.succeed("development");

  if (input.stage === "production") return Result.succeed("production");

  return Result.fail(new InvalidDeploymentConfiguration({ reason: "unsupported_remote_stage" }));
};

const isReleaseIdentity = (value: string, pattern: RegExp): boolean =>
  pattern.test(value) && !zeroValuePattern.test(value);

export const resolveDeploymentConfiguration = (
  input: DeploymentConfigurationInput
): Result.Result<ReleaseMetadata, InvalidDeploymentConfiguration> => {
  const mode = resolveTopologyMode(input);

  if (Result.isFailure(mode)) return Result.fail(mode.failure);

  if (mode.success === "development") {
    return Result.succeed({
      contractDigest: developmentContractDigest,
      gitRevision: developmentGitRevision,
    });
  }

  if (
    !isReleaseIdentity(input.contractDigest, contractDigestPattern) ||
    !isReleaseIdentity(input.gitRevision, gitRevisionPattern)
  ) {
    return Result.fail(new InvalidDeploymentConfiguration({ reason: "invalid_release_metadata" }));
  }

  return Result.succeed({
    contractDigest: input.contractDigest,
    gitRevision: input.gitRevision,
  });
};
