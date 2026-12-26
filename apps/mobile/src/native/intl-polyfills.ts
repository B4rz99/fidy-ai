import "@formatjs/intl-segmenter/polyfill.js";
import "@formatjs/intl-locale/polyfill.js";
import "@formatjs/intl-pluralrules/polyfill-force.js";
import "@formatjs/intl-pluralrules/locale-data/es.js";
import "@formatjs/intl-numberformat/polyfill-force.js";
import "@formatjs/intl-numberformat/locale-data/es.js";
import "@formatjs/intl-numberformat/locale-data/es-CO.js";
import { joinOffset } from "./offset-parts";

const { prototype } = Intl.DateTimeFormat;

const splitParts = prototype.formatToParts;

prototype.formatToParts = function joinedParts(date): Array<Intl.DateTimeFormatPart> {
  return joinOffset(splitParts.call(this, date));
};
