import * as React from "react";
import { type VariantProps, cva } from "class-variance-authority";
import { cn } from "@/ui/class-names";

const alertVariants = cva(
  "group/alert relative grid w-full gap-0.5 rounded-lg border px-2.5 py-2 text-left text-sm has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-18 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        destructive:
          "bg-error-subtle text-error-foreground *:data-[slot=alert-description]:text-error-foreground",
        success:
          "bg-success-subtle text-success-foreground *:data-[slot=alert-description]:text-success-foreground",
        warning:
          "bg-warning-subtle text-warning-foreground *:data-[slot=alert-description]:text-warning-foreground",
        information:
          "bg-info-subtle text-info-foreground *:data-[slot=alert-description]:text-info-foreground",
        pending: "bg-pending text-on-pastel *:data-[slot=alert-description]:text-on-pastel",
      },
    },
    defaultVariants: { variant: "default" },
  }
);

type DivProps = React.ComponentProps<"div">;

const Alert = ({
  className,
  variant,
  ...props
}: DivProps & VariantProps<typeof alertVariants>): React.JSX.Element => (
  <div
    data-slot="alert"
    role="alert"
    className={cn(alertVariants({ variant }), className)}
    {...props}
  />
);

const AlertTitle = ({ className, ...props }: DivProps): React.JSX.Element => (
  <div
    data-slot="alert-title"
    className={cn(
      "font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground",
      className
    )}
    {...props}
  />
);

const AlertDescription = ({ className, ...props }: DivProps): React.JSX.Element => (
  <div
    data-slot="alert-description"
    className={cn(
      "text-sm text-balance text-muted-foreground md:text-pretty [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
      className
    )}
    {...props}
  />
);

const AlertAction = ({ className, ...props }: DivProps): React.JSX.Element => (
  <div data-slot="alert-action" className={cn("absolute top-2 right-2", className)} {...props} />
);

const AlertActions = ({ className, ...props }: DivProps): React.JSX.Element => (
  <div
    data-slot="alert-actions"
    className={cn("flex flex-wrap gap-2 pt-2.5 group-has-[>svg]/alert:col-start-2", className)}
    {...props}
  />
);

export { Alert, AlertAction, AlertActions, AlertDescription, AlertTitle };
