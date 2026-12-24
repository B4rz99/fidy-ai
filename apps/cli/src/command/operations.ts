import { PATScope, patLifetimeDayOptions } from "@fidy/server/client";
import { Cause, DateTime, Effect, Option, Predicate, Schema } from "effect";
import { CliFailure, isCliFailure } from "../credential/contract";
import { login } from "../login/operations";
import {
  type CommandDependencies,
  LocalStatusAbsent,
  LocalStatusAvailable,
  LocalStatusExpired,
  LoggedIn,
  LoggedOut,
  PublicOutput,
} from "./contract";
import { failures, messages } from "./internal/presentation";

const maximumArguments = 9;

const maximumArgumentCharacters = 256;

const Arguments = Schema.Array(
  Schema.String.check(Schema.isMaxLength(maximumArgumentCharacters))
).check(Schema.isMaxLength(maximumArguments));

const loginInput = Effect.fn(function* (
  args: ReadonlyArray<string>,
  dependencies: CommandDependencies
) {
  if (args.length === 1) {
    const recipientLabel = yield* dependencies.readLine("Destinatario exacto: ");

    const scopes = (yield* dependencies.readLine(
      `Permisos (${PATScope.literals.join(", ")}; separados por coma): `
    )).split(",");

    const lifetimeDays = Number(
      yield* dependencies.readLine(`Duración fija en días (${patLifetimeDayOptions.join(", ")}): `)
    );

    return { recipientLabel, scopes, lifetimeDays };
  }

  if (
    args.length !== flagArgumentCount ||
    args[1] !== "--recipient" ||
    args[3] !== "--scopes" ||
    args[5] !== "--lifetime"
  ) {
    return yield* new CliFailure({ reason: "InvalidInput", cause: Option.none() });
  }

  return { recipientLabel: args[2], scopes: args[4]?.split(","), lifetimeDays: Number(args[6]) };
});

const flagArgumentCount = 7;

const showStatus = Effect.fn(function* (dependencies: CommandDependencies) {
  const local = yield* dependencies.store.load;
  const now = yield* DateTime.now;

  if (Option.isNone(local)) {
    return yield* dependencies.emit(LocalStatusAbsent.make({ availability: "absent" }));
  }

  const { grant } = local.value;

  yield* dependencies.emit(
    grant.pat.expiresAt.epochMilliseconds <= now.epochMilliseconds
      ? LocalStatusExpired.make({ availability: "expired", grant })
      : LocalStatusAvailable.make({ availability: "available", grant })
  );
});

const ignoreBrowser = (_url: string): Effect.Effect<void> => Effect.void;

const runLogin = Effect.fn(function* (
  args: ReadonlyArray<string>,
  dependencies: CommandDependencies,
  openApproval: (url: string) => Effect.Effect<void>
) {
  const noBrowser = args.includes("--no-browser");

  if (args.filter((argument) => argument === "--no-browser").length > 1) {
    return yield* new CliFailure({ reason: "InvalidInput", cause: Option.none() });
  }

  const request = yield* loginInput(
    args.filter((argument) => argument !== "--no-browser"),
    dependencies
  );

  const grant = yield* login(
    request,
    (event) =>
      dependencies
        .emit(event)
        .pipe(
          Effect.andThen(
            Predicate.isTagged(event, "ApprovalRequired") && !noBrowser
              ? openApproval(event.approvalUrl)
              : Effect.void
          )
        ),
    dependencies
  );

  return yield* dependencies.emit(LoggedIn.make({ grant }));
});

export const runCommand = Effect.fn(function* (
  input: unknown,
  dependencies: CommandDependencies,
  openApproval: (url: string) => Effect.Effect<void> = ignoreBrowser
) {
  const args = yield* Schema.decodeUnknownEffect(Arguments)(input).pipe(
    Effect.mapError(
      (cause) => new CliFailure({ reason: "InvalidInput", cause: Option.some(cause) })
    )
  );

  switch (args[0]) {
    case "login": {
      return yield* runLogin(args, dependencies, openApproval);
    }

    case "status": {
      if (args.length !== 1) {
        return yield* new CliFailure({ reason: "InvalidInput", cause: Option.none() });
      }

      return yield* showStatus(dependencies);
    }

    case "logout": {
      if (args.length !== 1) {
        return yield* new CliFailure({ reason: "InvalidInput", cause: Option.none() });
      }

      yield* dependencies.store.clear;

      return yield* dependencies.emit(LoggedOut.make({}));
    }

    case undefined:
    default:
      return yield* new CliFailure({ reason: "InvalidInput", cause: Option.none() });
  }
});

const outputCodec = PublicOutput.pipe(Schema.toCodecJson, Schema.fromJsonString);

const hexadecimalRadix = 16;

const escapeTerminalControls = (text: string): string =>
  text.replace(
    /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(hexadecimalRadix).padStart(4, "0")}`
  );

export const formatOutput = Effect.fn(function* (output: PublicOutput, json: boolean) {
  const text = escapeTerminalControls(yield* Schema.encodeEffect(outputCodec)(output));

  return json ? `${text}\n` : `${messages[output._tag]}\n${text}\n`;
});

export const formatFailure = ({
  reason,
  json,
}: Readonly<{ reason: CliFailure["reason"]; json: boolean }>): string => {
  const message = failures[reason];

  return json
    ? Schema.encodeSync(
        Schema.fromJsonString(Schema.Struct({ code: Schema.String, message: Schema.String }))
      )({ code: reason, message }) + "\n"
    : message + "\n";
};

type CommandFailureReport = Readonly<{ message: string; interrupted: boolean }>;

export const formatCommandFailure = ({
  cause,
  json,
}: Readonly<{ cause: Cause.Cause<unknown>; json: boolean }>): CommandFailureReport => {
  const failure = Cause.findErrorOption(cause).pipe(Option.filter(isCliFailure));

  const interrupted =
    Cause.hasInterrupts(cause) || Option.exists(failure, (error) => error.reason === "Cancelled");

  const reason = Option.match(failure, {
    onNone: (): CliFailure["reason"] => (interrupted ? "Cancelled" : "TransportUnavailable"),
    onSome: (error) => error.reason,
  });

  return { message: formatFailure({ reason, json }), interrupted };
};
