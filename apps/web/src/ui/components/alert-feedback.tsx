import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import AlertCircleIcon from "@hugeicons/core-free-icons/AlertCircleIcon";
import InformationCircleIcon from "@hugeicons/core-free-icons/InformationCircleIcon";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { JSX } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "./alert";
import { Button } from "./button";
import { focusAlert } from "./focus-alert";
import { Spinner } from "./spinner";

export type Feedback = Readonly<{
  variant: "warning" | "destructive" | "information";
  title: string;
  description: string;
}>;

export type FeedbackPresentation = "plain" | "pending" | "focused" | "stale" | "focused-stale";

const feedbackIcons: Readonly<Record<Feedback["variant"], IconSvgElement>> = {
  warning: Alert02Icon,
  destructive: AlertCircleIcon,
  information: InformationCircleIcon,
};

type PresentationFlags = Readonly<{ focus: boolean; pending: boolean; stale: boolean }>;

const presentationFlags = (presentation: FeedbackPresentation): PresentationFlags => ({
  focus: presentation === "focused" || presentation === "focused-stale",
  pending: presentation === "pending",
  stale: presentation === "stale" || presentation === "focused-stale",
});

export const AlertFeedback = ({
  feedback,
  presentation,
}: Readonly<{
  feedback: Feedback;
  presentation: FeedbackPresentation;
}>): JSX.Element => {
  const { focus, pending, stale } = presentationFlags(presentation);

  return (
    <Alert
      ref={focus ? focusAlert : undefined}
      role={pending ? "status" : "alert"}
      tabIndex={focus ? -1 : undefined}
      variant={feedback.variant}
    >
      {pending ? (
        <Spinner className="size-4" />
      ) : (
        <HugeiconsIcon
          icon={feedbackIcons[feedback.variant]}
          strokeWidth={1.5}
          aria-hidden="true"
        />
      )}
      <AlertTitle>{feedback.title}</AlertTitle>
      <AlertDescription>{feedback.description}</AlertDescription>
      {stale ? (
        <AlertActions>
          <Button
            contentLayout="wrap"
            nativeButton={false}
            render={<Link to="/login" reloadDocument />}
            variant="outline"
          >
            Iniciar sesión de nuevo
          </Button>
        </AlertActions>
      ) : null}
    </Alert>
  );
};
