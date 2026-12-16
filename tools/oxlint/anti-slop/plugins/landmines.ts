import plugin from "@interfere/landmines";

import { withModes } from "../modes/wrap.ts";

/** `@interfere/landmines` with a `mode` option on every rule. Register it as `{ name: "landmines", specifier: "<this file>" }`. */
export default withModes(plugin);
