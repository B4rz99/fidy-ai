import "./settings.css";
import Moon02Icon from "@hugeicons/core-free-icons/Moon02Icon";
import Shield01Icon from "@hugeicons/core-free-icons/Shield01Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import { type ComponentProps, type JSX, type ReactNode } from "react";
import { fidyLogoUrl } from "@/ui/brand";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { useTheme } from "./theme";
import "./application.css";

const mascot = new URL("../assets/access/mascot.webp", import.meta.url).href;

const habitat = new URL("../assets/access/habitat-ceiba.webp", import.meta.url).href;

const habitat384 = new URL("../assets/access/habitat-ceiba-384.webp", import.meta.url).href;

const habitat768 = new URL("../assets/access/habitat-ceiba-768.webp", import.meta.url).href;

const mascot192 = new URL("../assets/access/mascot-192.webp", import.meta.url).href;

const mascot384 = new URL("../assets/access/mascot-384.webp", import.meta.url).href;

export const ApplicationSurface = ({
  children,
}: Readonly<{ children: ReactNode }>): JSX.Element => {
  const { theme, toggle, mounted } = useTheme();

  return (
    <div ref={mounted} className="signed-in-theme application-shell">
      <svg width="0" height="0" aria-hidden="true" className="application-logo-filter">
        <defs>
          <filter id="application-logo-knockout" colorInterpolationFilters="sRGB">
            <feColorMatrix
              in="SourceGraphic"
              type="matrix"
              values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 3 3 3 0 0"
              result="visible-logo"
            />
            <feComposite in="SourceGraphic" in2="visible-logo" operator="in" />
          </filter>
        </defs>
      </svg>
      {children}
      <div className="application-theme-control">
        <Button
          className="application-theme-button"
          variant="outline"
          size="icon"
          onClick={toggle}
          aria-label={theme === "dark" ? "Activar tema claro" : "Activar tema oscuro"}
        >
          <HugeiconsIcon
            icon={theme === "dark" ? Sun03Icon : Moon02Icon}
            size={22}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </Button>
      </div>
    </div>
  );
};

export const AccountProtectionControl = ({
  label,
  children,
}: Readonly<{ label: string; children: ReactNode }>): JSX.Element => (
  <div className="application-link-control">
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={label}
            className="application-link-button"
            size="icon"
            type="button"
            variant="outline"
          />
        }
      >
        <HugeiconsIcon icon={Shield01Icon} size={22} strokeWidth={1.5} aria-hidden="true" />
        <span className="application-link-dot" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8}>
        {children}
      </PopoverContent>
    </Popover>
  </div>
);

export const ApplicationNotice = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => (
  <div className="application-notice">{children}</div>
);

export const ApplicationWordmark = (): JSX.Element => (
  <img className="application-logo" src={fidyLogoUrl} alt="Fidy" />
);

export const ApplicationHabitat = (): JSX.Element => (
  <div className="application-habitat" aria-hidden="true">
    <img
      className="application-habitat-plants"
      src={habitat384}
      srcSet={`${habitat384} 384w, ${habitat768} 768w, ${habitat} 1536w`}
      sizes="360px"
      alt=""
      loading="lazy"
      decoding="async"
      fetchPriority="low"
    />
    <img
      className="application-habitat-mascot"
      src={mascot192}
      srcSet={`${mascot192} 192w, ${mascot384} 384w, ${mascot} 1024w`}
      sizes="175px"
      alt=""
      loading="lazy"
      decoding="async"
      fetchPriority="low"
    />
  </div>
);

export const ApplicationLogoutAction = (props: ComponentProps<typeof Button>): JSX.Element => (
  <Button {...props} className="application-logout" variant="ghost" />
);

export const ApplicationMenuAction = (props: ComponentProps<typeof Button>): JSX.Element => (
  <Button {...props} className="application-theme-button" variant="outline" size="icon" />
);
