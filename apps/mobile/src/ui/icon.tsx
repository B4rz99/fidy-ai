import type { JSX } from "react";
import Svg, { Path } from "react-native-svg";
import { decorative } from "./decorative";

const hugeiconsStroke = 1.5;

const hugeiconsViewBox = "0 0 24 24";

type IconProps = Readonly<{ size: number; color: string }>;

const OutlineIcon = ({
  paths,
  size,
  color,
}: Readonly<IconProps & { paths: ReadonlyArray<string> }>): JSX.Element => (
  <Svg width={size} height={size} viewBox={hugeiconsViewBox} fill="none" {...decorative}>
    {paths.map((path) => (
      <Path
        key={path}
        d={path}
        stroke={color}
        strokeWidth={hugeiconsStroke}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ))}
  </Svg>
);

const tick02 = ["M5 14L8.5 17.5L19 6.5"];

const faceId = [
  "M2.5 8.18677C2.60406 6.08705 2.91537 4.77792 3.84664 3.84664C4.77792 2.91537 6.08705 2.60406 8.18677 2.5M21.5 8.18677C21.3959 6.08705 21.0846 4.77792 20.1534 3.84664C19.2221 2.91537 17.9129 2.60406 15.8132 2.5M15.8132 21.5C17.9129 21.3959 19.2221 21.0846 20.1534 20.1534C21.0846 19.2221 21.3959 17.9129 21.5 15.8132M8.18676 21.5C6.08705 21.3959 4.77792 21.0846 3.84664 20.1534C2.91537 19.2221 2.60406 17.9129 2.5 15.8132",
  "M17.5 17L17.2978 16.1511C17.1307 15.4497 16.5989 14.8925 15.9061 14.6929L13.5 13.9994L13.4997 12.5318C14.3964 11.9266 14.9997 10.7955 14.9997 9.5C14.9997 7.567 13.6565 6 11.9997 6C10.3428 6 8.99966 7.567 8.99966 9.5C8.99966 10.7955 9.60296 11.9266 10.4997 12.5318L10.5 13.9994L8.10885 14.6994C7.43747 14.896 6.91757 15.429 6.73787 16.1051L6.5 17",
];

const fingerPrint = [
  "M7.42857 3.36201C11.3996 0.664089 17.136 2.12432 19.2301 6.41803M10.8571 21.9236C15.5839 22.5822 20 18.8952 20 14.2103V10.3333M7.42857 20.6058C5.35602 19.1977 4 16.8583 4 14.2103V9.75757C4 8.57285 4.27144 7.44988 4.75704 6.44444",
  "M16 13.8C16 16.1196 14.2091 18 12 18C9.79086 18 8 16.1196 8 13.8V10.2C8 9.55584 8.13811 8.94555 8.38493 8.4M12 6C14.2091 6 16 7.8804 16 10.2",
  "M12 10.5L12 13.5",
];

const userCircle = [
  "M18.4984 19.1511C17.3377 17.4018 15.2947 16.2009 12.9313 16.0569L11.9984 16C11.6652 16.0083 11.3547 16.0194 11.0617 16.0325C8.71722 16.1376 6.66598 17.3796 5.5 19.1511",
  "M14.9961 10C14.9961 11.6569 13.6529 13 11.9961 13C10.3392 13 8.99609 11.6569 8.99609 10C8.99609 8.34315 10.3392 7 11.9961 7C13.6529 7 14.9961 8.34315 14.9961 10Z",
  "M22 12C22 17.5228 17.5228 22 12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C17.5228 2 22 6.47715 22 12Z",
];

const arrowLeft01 = ["M15 6C15 6 9.00001 10.4189 9 12C8.99999 13.5812 15 18 15 18"];

const arrowRight01 = ["M9.00005 6C9.00005 6 15 10.4189 15 12C15 13.5812 9 18 9 18"];

const backspace = [
  "M9 5H19C20.1 5 21 5.9 21 7V17C21 18.1 20.1 19 19 19H9L3 12L9 5ZM12 9.5L17 14.5M17 9.5L12 14.5",
];

export const ArrowLeftIcon = (props: IconProps): JSX.Element => (
  <OutlineIcon {...props} paths={arrowLeft01} />
);

export const ArrowRightIcon = (props: IconProps): JSX.Element => (
  <OutlineIcon {...props} paths={arrowRight01} />
);

export const BackspaceIcon = (props: IconProps): JSX.Element => (
  <OutlineIcon {...props} paths={backspace} />
);

export const TickIcon = (props: IconProps): JSX.Element => (
  <OutlineIcon {...props} paths={tick02} />
);

export const FaceIdIcon = (props: IconProps): JSX.Element => (
  <OutlineIcon {...props} paths={faceId} />
);

export const FingerPrintIcon = (props: IconProps): JSX.Element => (
  <OutlineIcon {...props} paths={fingerPrint} />
);

export const UserCircleIcon = (props: IconProps): JSX.Element => (
  <OutlineIcon {...props} paths={userCircle} />
);
