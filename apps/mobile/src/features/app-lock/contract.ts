import { Context, Effect, Layer, Option, Ref, Schema } from "effect";

export const BiometryKind = Schema.Literals(["face-id", "touch-id", "fingerprint"]);

export type BiometryKind = typeof BiometryKind.Type;

export const LockNotice = Schema.Literals(["NotConfirmed", "LogoutFailed"]);

export type LockNotice = typeof LockNotice.Type;

export const AppLockState = Schema.Struct({
  screen: Schema.Literals(["None", "Offer", "Lock"]),
  kind: BiometryKind,
  protection: Schema.Literals(["Unavailable", "Off", "On"]),
  notice: Schema.optionalKey(LockNotice),
  cover: Schema.Literals(["None", "Away", "Opening"]),
  loggingOut: Schema.Boolean,
});

export type AppLockState = typeof AppLockState.Type;

export type OverlayKind = AppLockState["screen"] | "Cover";

export const overlayOf = ({ cover, screen }: AppLockState): OverlayKind =>
  cover === "None" ? screen : "Cover";

export type RootScreen = "login" | "app";

export const holdCover = ({
  state,
  wasOverlaid,
  rootInView,
  rootDue,
}: Readonly<{
  state: AppLockState;
  wasOverlaid: boolean;
  rootInView: Option.Option<RootScreen>;
  rootDue: RootScreen;
}>): AppLockState => {
  const isSwapping = Option.exists(rootInView, (root) => root !== rootDue);

  if (overlayOf(state) !== "None" || !wasOverlaid || !isSwapping) return state;

  return { ...state, cover: rootDue === "app" ? "Opening" : "Away" };
};

export const Presence = Schema.Literals(["active", "inactive", "background"]);

export type Presence = typeof Presence.Type;

export const decidePresence = ({
  status,
  isTopActivity,
}: Readonly<{ status: Presence; isTopActivity: boolean }>): Presence =>
  status === "active" && !isTopActivity ? "inactive" : status;

export type ConfirmationPurpose = "Unlock" | "ChangeSetting";

export class Unconfirmed extends Schema.TaggedError<
  Unconfirmed,
  { readonly brand: unique symbol }
>()("Unconfirmed", { reason: Schema.Literals(["Cancelled", "Failed"]) }) {}

export class Biometrics extends Context.Service<
  Biometrics,
  {
    readonly kind: Effect.Effect<BiometryKind>;
    readonly enrolled: Effect.Effect<boolean>;
    readonly confirm: (purpose: ConfirmationPurpose) => Effect.Effect<void, Unconfirmed>;
  }
>()("@fidy/mobile/features/app-lock/contract/Biometrics") {}

export class OfferAnswer extends Context.Service<
  OfferAnswer,
  {
    readonly declined: Effect.Effect<boolean>;
    readonly decline: Effect.Effect<void>;
  }
>()("@fidy/mobile/features/app-lock/contract/OfferAnswer") {
  static readonly memory: Layer.Layer<OfferAnswer> = Layer.effect(
    this,
    Ref.make(false).pipe(
      Effect.map((declined) =>
        OfferAnswer.of({
          declined: Ref.get(declined),
          decline: Ref.set(declined, true),
        })
      )
    )
  );
}

export const Unlock = Schema.TaggedStruct("unlock", {});

export const AnswerOffer = Schema.TaggedStruct("offer", { accepted: Schema.Boolean });

export const SetProtection = Schema.TaggedStruct("protection", { enabled: Schema.Boolean });

export const ChangePresence = Schema.TaggedStruct("presence", { presence: Presence });

export const AppLockCommand = Schema.Union([Unlock, AnswerOffer, SetProtection, ChangePresence]);
