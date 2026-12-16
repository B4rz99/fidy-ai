import type { JSX } from "react";
import Svg, { Path } from "react-native-svg";

const hugeiconsStroke = 1.5;

const hugeiconsViewBox = "0 0 24 24";

const tick02Path = "M5 14L8.5 17.5L19 6.5";

export const TickIcon = ({
  size,
  color,
}: Readonly<{ size: number; color: string }>): JSX.Element => (
  <Svg width={size} height={size} viewBox={hugeiconsViewBox} fill="none" accessible={false}>
    <Path
      d={tick02Path}
      stroke={color}
      strokeWidth={hugeiconsStroke}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Svg>
);
