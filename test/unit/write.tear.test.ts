/**
 * write.ts as tear properties: the tree written as the request reads it holds
 * what its doc promises -
 *
 * - a whole selection writes every viewport line once, and offers exactly the
 *   elements that can be acted on, in page order;
 * - leaving lines out writes none of them, and offers none of their elements;
 * - a part given as a summary offers only what the whole write offers, and
 *   writes none of its element lines;
 * - an element's line starts with its number and words, carries its states,
 *   its value and its link, and a mark comes last;
 * - with text kept out of the tree, every text line comes after the text
 *   marker;
 * - a line under a region is indented deeper than one under none;
 * - the same tree writes the same.
 */

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect } from "vitest";
import { Texts } from "../../src/contracts/texts.ts";
import { DEFAULT_PROFILE } from "../../src/profile.ts";
import type { Element, PageTree, Part, TreeLine } from "../../src/reading/tree.ts";
import { acts, Keep } from "../../src/reading/tree.ts";
import type { Selection, Written } from "../../src/reading/write.ts";
import {
  elementLine,
  elementWords,
  INDENT,
  lineText,
  SHORT_NAME_CHARS,
  wholeSelection,
  writePage,
} from "../../src/reading/write.ts";

const TEXTS = new Texts(DEFAULT_PROFILE.texts);
const MARK = "tried here 2 times";
/** The marker the text block opens with (write.ts TEXT_PART). */
const TEXT_PART = "text:";
/** The most extra elements, left-out lines, name characters and nearest summary elements. */
const MOST_EXTRA_ELEMENTS = 8;
const MOST_LEFT_OUT = 4;
const MOST_NAME_CHARS = 10;
const SUMMARY_NEAREST = 4;
/** The longest name an element's line writes here. */
const NAME_CHARS = SHORT_NAME_CHARS;
const marking = new Map<number, string>();
const reading = DEFAULT_PROFILE.reading;

function element(number: number, extra: Partial<Element> = {}): Element {
  return {
    number,
    binding: { session: "", target: "", backendNodeId: number },
    role: "button",
    axRole: "button",
    axName: `Item ${number}`,
    name: `Item ${number}`,
    states: [],
    value: undefined,
    secretLength: undefined,
    href: undefined,
    clickable: false,
    pointer: false,
    words: false,
    disabled: false,
    kind: { kind: "click" },
    keep: Keep.Clickable,
    part: "viewport",
    rect: { x: 0, y: 0, w: 10, h: 10 },
    ...extra,
  };
}

/**
 * A page of `count` more elements: a banner region with an element and a text,
 * a form region with two elements (states, link, pointer), the rest at the top
 * level, each with its text after it, and a text at the end.
 */
function page(count: number): PageTree {
  const lines: TreeLine[] = [];
  const elements: Element[] = [];
  const line = (of: TreeLine["line"], parent?: number, part: Part = "viewport") => {
    lines.push({ line: of, depth: 0, part, parent });
    return lines.length - 1;
  };
  const add = (each: Element, parent?: number, part: Part = "viewport") => {
    elements.push({ ...each, part });
    return line({ kind: "element", element: elements.length - 1 }, parent, part);
  };
  const banner = line({ kind: "region", role: "banner", name: "" });
  add(element(2), banner);
  line({ kind: "text", text: "A first text" }, banner);
  const form = line({ kind: "region", role: "form", name: "Booking" });
  add(element(3, { states: [["expanded", "false"]], href: "/next" }), form);
  add(element(4, { clickable: true, pointer: true }), form);
  for (let at = 0; at < count; at += 1) {
    // Some elements cannot act: a disabled one, and one shown only as a dropdown's option.
    add(element(5 + at, at % 3 === 2 ? { disabled: true } : at % 4 === 3 ? { kind: { kind: "shown" } } : {}));
  }
  // One at the top level: a page always has a line under no region to compare with.
  add(element(5 + count));
  line({ kind: "text", text: "A second text" }, form);
  // The parts off the screen hold their own regions and elements.
  ["above", "below"].forEach((part, which) => {
    const region = line({ kind: "region", role: part, name: "" }, undefined, part as Part);
    for (let at = 0; at < count; at += 1) add(element(100 + 100 * which + at), region, part as Part);
  });
  return {
    url: "https://site.test/",
    title: "",
    scroll: { top: 0, maxTop: 0 },
    viewport: { x: 0, y: 0, w: 1280, h: 720 },
    elements,
    lines,
    changing: new Set(),
  };
}

/** The viewport's lines written as lines of their own (regions come with the lines under them). */
function viewportLines(tree: PageTree): number[] {
  return tree.lines.flatMap(({ part, line }, at) => (part === "viewport" && line.kind !== "region" ? [at] : []));
}

/** How many written lines say exactly a line's text. */
function count(tree: PageTree, written: Written, at: number): number {
  const said = lineText(tree, at, marking, TEXTS, true);
  return written.lines.filter((line) => line.trim() === said).length;
}

/** The elements that can be acted on, in page order. */
function actable(tree: PageTree): number[] {
  return tree.lines.flatMap(({ line }) => {
    if (line.kind !== "element") return [];
    const each = tree.elements[line.element]!;
    return !each.disabled && each.kind.kind !== "shown" ? [line.element] : [];
  });
}

const elements = gen.int(1, MOST_EXTRA_ELEMENTS);
const part = gen.constantFrom<"above" | "below">("above", "below");

describe("writing the page", () => {
  propTest(
    "writes every viewport line once, offering the elements that can be acted on",
    property(elements, (count_) => {
      const tree = page(count_);
      const written = writePage(tree, wholeSelection(), marking, reading, TEXTS);
      for (const at of viewportLines(tree)) expect(count(tree, written, at)).toBe(1);
      expect(written.offered).toEqual(actable(tree));
      for (const each of written.offered) expect(acts(tree.elements[each]!)).toBe(true);
    }),
  );

  propTest(
    "writes none of the lines left out, and offers none of their elements",
    property(elements, gen.array(gen.int(0, MOST_LEFT_OUT), { maxLength: MOST_LEFT_OUT }), (count_, chosen) => {
      const tree = page(count_);
      const lines = viewportLines(tree);
      const out = new Set(chosen.map((at) => lines[at % lines.length]!));
      const written = writePage(tree, { ...wholeSelection(), leftOut: out }, marking, reading, TEXTS);
      for (const at of out) expect(count(tree, written, at)).toBe(0);
      const gone = new Set(
        tree.lines.flatMap(({ line }, at) => (out.has(at) && line.kind === "element" ? [line.element] : [])),
      );
      expect(written.offered.filter((each) => gone.has(each))).toEqual([]);
    }),
  );

  propTest(
    "offers from a summary only what the whole write offers, and writes none of its element lines",
    property(elements, part, (count_, shown) => {
      const tree = page(count_);
      const whole = writePage(tree, wholeSelection(), marking, reading, TEXTS);
      const selection: Selection = { ...wholeSelection(), [shown]: "summary" };
      const summary = writePage(tree, selection, marking, reading, TEXTS);
      expect(summary.offered.filter((each) => !whole.offered.includes(each))).toEqual([]);
      const ofPart = tree.lines.flatMap(({ part: at, line }, index) =>
        at === shown && line.kind === "element" ? [index] : [],
      );
      expect(ofPart.length).toBeGreaterThan(0);
      for (const at of ofPart) expect(count(tree, summary, at)).toBe(0);
      const ofPartElements = new Set(
        ofPart.flatMap((at) => {
          const line = tree.lines[at]!.line;
          return line.kind === "element" ? [line.element] : [];
        }),
      );
      // One region per part: the nearest at most.
      const offeredOfPart = summary.offered.filter((each) => ofPartElements.has(each));
      expect(offeredOfPart.length).toBe(Math.min(SUMMARY_NEAREST, ofPartElements.size));
    }),
  );

  propTest(
    "writes an element's line from its number and words, and ends it with a mark",
    property(gen.string({ maxLength: MOST_NAME_CHARS }), (name) => {
      const each = element(2, {
        name,
        states: [
          ["expanded", "false"],
          ["checked", undefined],
        ],
        value: "v",
        href: "/here",
      });
      const said = elementLine(each, TEXTS, NAME_CHARS);
      expect(said.startsWith(`2 ${elementWords(each, NAME_CHARS)}`)).toBe(true);
      expect(said).toContain(`2 ${each.role}`);
      if (each.name !== "") expect(said).toContain(each.name);
      expect(said).toContain("[expanded=false]");
      expect(said).toContain("[checked]");
      expect(said).toContain("[value=v]");
      expect(said).toContain("href=/here");

      const tree = page(2);
      const at = tree.lines.findIndex(({ line }) => line.kind === "element");
      const marked = new Map([[(tree.lines[at]!.line as { element: number }).element, MARK]]);
      expect(lineText(tree, at, marked, TEXTS, true).endsWith(` · ${MARK}`)).toBe(true);
    }),
  );

  propTest(
    "writes the texts apart after the text marker when they are kept out of the tree",
    property(elements, (count_) => {
      const tree = page(count_);
      const written = writePage(tree, wholeSelection(), marking, { ...reading, textInTree: false }, TEXTS);
      const marker = written.lines.findIndex((line) => line.trim() === TEXT_PART);
      expect(marker).toBeGreaterThanOrEqual(0);
      for (const at of tree.lines.flatMap(({ line }, index) => (line.kind === "text" ? [index] : []))) {
        const said = lineText(tree, at, marking, TEXTS, true);
        expect(written.lines.findIndex((line) => line.trim() === said)).toBeGreaterThan(marker);
      }
    }),
  );

  propTest(
    "indents a line under its regions deeper than one under none",
    property(elements, (count_) => {
      const tree = page(count_);
      // Regions nest as a tree: without that every line is at the top level.
      const written = writePage(tree, wholeSelection(), marking, { ...reading, regionTree: true }, TEXTS);
      const depth = (said: string) => (said.length - said.trimStart().length) / INDENT.length;
      const said = (at: number) =>
        written.lines.find((line) => line.trim() === lineText(tree, at, marking, TEXTS, true))!;
      const underRegion = tree.lines.findIndex(({ line, parent }) => line.kind === "element" && parent !== undefined);
      const topLevel = tree.lines.findIndex(({ line, parent }) => line.kind === "element" && parent === undefined);
      expect(depth(said(underRegion))).toBeGreaterThan(depth(said(topLevel)));
    }),
  );

  propTest(
    "writes the same tree the same",
    property(elements, (count_) => {
      const write = () => JSON.stringify(writePage(page(count_), wholeSelection(), marking, reading, TEXTS));
      expect(write()).toBe(write());
    }),
  );
});
