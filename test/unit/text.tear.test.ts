/**
 * text.ts as tear properties: the reading's own idea of characters and white
 * space, checked against Unicode's definition rather than JavaScript's -
 *
 * - words splits on Unicode White_Space only (no U+FEFF, and U+0085 yes),
 *   never yielding an empty word;
 * - collapse and trim are idempotent, keep the words, and leave no white
 *   space at the edges;
 * - length counts code points (an emoji is one), and adds up over
 *   concatenation;
 * - take keeps a prefix of exactly min(length, count) characters;
 * - cut is that prefix plus an ellipsis, and never longer than asked;
 * - asciiLower is idempotent and sameButAsciiCase is reflexive, symmetric and
 *   blind to ASCII case only;
 * - a 64-bit integer is also a decimal, and decimal reads back a number's own
 *   text; integer stays within 64 bits.
 */

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect } from "vitest";
import {
  asciiLower,
  collapse,
  cut,
  decimal,
  ELLIPSIS,
  integer,
  length,
  sameButAsciiCase,
  take,
  trim,
  words,
} from "../../src/text.ts";

/** Unicode White_Space, from its code points, independently of the module's regex. */
const WHITE_SPACE = new Set(
  [
    ...Array.from({ length: 5 }, (_, at) => 0x09 + at),
    0x20,
    0x85,
    0xa0,
    0x1680,
    ...Array.from({ length: 11 }, (_, at) => 0x2000 + at),
    0x2028,
    0x2029,
    0x202f,
    0x205f,
    0x3000,
  ].map((point) => String.fromCodePoint(point)),
);

/** The white space a text begins or ends with, by Unicode's definition. */
const isSpace = (character: string | undefined) => character !== undefined && WHITE_SPACE.has(character);

function wordsByUnicode(text: string): string[] {
  const found: string[] = [];
  let word = "";
  for (const character of text) {
    if (WHITE_SPACE.has(character)) {
      if (word !== "") found.push(word);
      word = "";
    } else word += character;
  }
  if (word !== "") found.push(word);
  return found;
}

/** The longest text these properties build, and the most characters they ask for. */
const MOST_CHARS = 12;
/** The longest integer text a 64-bit bound is checked over, and the shortest cut. */
const MOST_DIGITS = 20;
const LEAST_CUT_CHARS = 1;
/** The bounds of a signed 64-bit integer, as src/text.ts reads them. */
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
/** Characters that tell the reading's idea of text from JavaScript's. */
const CHARS = [
  "a",
  "Z",
  "1",
  ".",
  "-",
  "+",
  "e",
  "é",
  "\u0301",
  " ",
  "\t",
  "\n",
  "\r",
  "\u0085",
  "\u00a0",
  "\u2028",
  "\u2029",
  "\u3000",
  "\ufeff",
  "😀",
  "𝄞",
];

const text = gen.array(gen.constantFrom(...CHARS), { maxLength: MOST_CHARS }).map((chars) => chars.join(""));
const count = gen.int(0, MOST_CHARS);
/** A text of characters ASCII has no capital of: the ones any case folding must leave alone. */
const nonAscii = gen
  .array(gen.constantFrom("É", "é", "😀", "𝄞", "\u0301"), { maxLength: MOST_CHARS })
  .map((chars) => chars.join(""));

describe("text", () => {
  propTest(
    "splits words on Unicode white space, never empty",
    property(text, (value) => {
      expect(words(value)).toEqual(wordsByUnicode(value));
      expect(words(value).every((word) => word !== "")).toBe(true);
    }),
  );

  propTest(
    "collapses and trims idempotently, keeping the words",
    property(text, (value) => {
      const collapsed = collapse(value);
      expect(collapse(collapsed)).toBe(collapsed);
      expect(words(collapsed)).toEqual(words(value));
      expect(collapsed.startsWith(" ") || collapsed.endsWith(" ")).toBe(false);

      const trimmed = trim(value);
      expect(trim(trimmed)).toBe(trimmed);
      expect(words(trimmed)).toEqual(words(value));
      expect(isSpace([...trimmed][0]) || isSpace([...trimmed].at(-1))).toBe(false);
      expect(trim(collapsed)).toBe(collapsed);
    }),
  );

  propTest(
    "counts code points, and adds them up",
    property(text, text, (a, b) => {
      expect(length(a)).toBe([...a].length);
      expect(length(a + b)).toBe(length(a) + length(b));
    }),
  );

  propTest(
    "takes a prefix of exactly the characters asked for",
    property(text, count, (value, asked) => {
      const taken = take(value, asked);
      expect(value.startsWith(taken)).toBe(true);
      expect(length(taken)).toBe(Math.min(length(value), asked));
      expect(take(value, length(value))).toBe(value);
    }),
  );

  propTest(
    "cuts to the characters asked for, an ellipsis where it was cut",
    property(text, gen.int(LEAST_CUT_CHARS, MOST_CHARS), (value, max) => {
      const shorter = cut(value, max);
      expect(length(shorter)).toBeLessThanOrEqual(max);
      if (length(value) <= max) {
        expect(shorter).toBe(value);
        return;
      }
      expect(shorter.endsWith(ELLIPSIS)).toBe(true);
      expect(value.startsWith(shorter.slice(0, -ELLIPSIS.length))).toBe(true);
    }),
  );

  propTest(
    "lowers no character ASCII has no capital of",
    property(nonAscii, (value) => {
      expect(asciiLower(value)).toBe(value);
    }),
  );

  propTest(
    "lowers ASCII only, and compares but for its case",
    property(text, text, (a, b) => {
      expect(asciiLower(asciiLower(a))).toBe(asciiLower(a));
      expect(sameButAsciiCase(a, a)).toBe(true);
      expect(sameButAsciiCase(a, b)).toBe(sameButAsciiCase(b, a));
      expect(sameButAsciiCase(a, asciiLower(a))).toBe(true);
      // Only ASCII letters are lowered: every other character stays as it is.
      for (const character of a) {
        if ((character.codePointAt(0) ?? 0) > 0x7f) expect(asciiLower(character)).toBe(character);
      }
    }),
  );

  propTest(
    "reads a number's own text back",
    property(
      gen.float64().filter((n) => Number.isFinite(n) && !Object.is(n, -0)),
      (n) => {
        expect(decimal(String(n))).toBe(n);
        if (Number.isSafeInteger(n)) expect(integer(String(n))).toBe(BigInt(n));
      },
    ),
  );

  propTest(
    "reads an integer as a decimal, within 64 bits",
    property(
      gen.constantFrom("", "-", "+"),
      gen
        .array(gen.constantFrom("0", "1", "5", "9"), { minLength: 1, maxLength: MOST_DIGITS })
        .map((digits) => digits.join("")),
      (sign, digits) => {
        const value = sign + digits;
        const whole = integer(value);
        if (whole === undefined) return;
        const read = decimal(value);
        // -0 reads back as -0, the bigint as 0: the same number for the reading.
        expect(read === 0 ? 0 : read).toBe(Number(whole));
        expect(whole).toBeGreaterThanOrEqual(INT64_MIN);
        expect(whole).toBeLessThanOrEqual(INT64_MAX);
      },
    ),
  );
});
