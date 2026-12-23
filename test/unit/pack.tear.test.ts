/**
 * pack as tear properties: the request is packed into a budget and an option
 * limit, and the invariants are the ones its doc states as facts -
 *
 * - the viewport's options are asked exactly once over the groups, in page
 *   order, each group with the same fixed options;
 * - a bigger budget never asks more groups, and one request stays one;
 * - every group's round is numbered 1..of;
 * - the finalists request offers finalists alone, at least one, in budget;
 * - with no option limit and a huge budget the viewport is written whole;
 * - the same input packs the same;
 * - a packed request stays in budget (or pack throws TooBig).
 */

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect, it } from "vitest";
import { Texts } from "../../src/contracts/texts.ts";
import type { Packed, PackInput, Packing } from "../../src/decider/pack.ts";
import { pack, packFinalists, TooBig } from "../../src/decider/pack.ts";
import type { PageSteps } from "../../src/decider/request.ts";
import { estimate } from "../../src/decider/tokens.ts";
import { DEFAULT_PROFILE } from "../../src/profile.ts";
import type { Element, PageTree, TreeLine } from "../../src/reading/tree.ts";
import { Keep } from "../../src/reading/tree.ts";

const NO_STEPS: PageSteps = { scrollDown: false, scrollUp: false, solveCaptcha: false, back: false };
/** A budget no viewport of these properties is near. */
const HUGE = 100_000;
/** Buttons in a page: enough to overflow a small option limit. */
const LEAST_BUTTONS = 1;
const MOST_BUTTONS = 40;

function button(number: number, name: string): Element {
  return {
    number,
    binding: { session: "", target: "", backendNodeId: number },
    role: "button",
    axRole: "button",
    axName: name,
    name,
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
  };
}

/** A viewport of `buttons` time slots, a line of text after every fifth. */
function page(buttons: number): PageTree {
  const elements = Array.from({ length: buttons }, (_, n) => button(n + 2, `${(n % 12) + 1}:00 PM Reserve`));
  const lines: TreeLine[] = [];
  elements.forEach((_, index) => {
    lines.push({ line: { kind: "element", element: index }, depth: 0, part: "viewport", parent: undefined });
    if (index % 5 === 4)
      lines.push({
        line: { kind: "text", text: `Booked ${index} times today` },
        depth: 0,
        part: "viewport",
        parent: undefined,
      });
  });
  return {
    url: "https://site.test/restaurant",
    title: "",
    scroll: { top: 0, maxTop: 0 },
    viewport: { x: 0, y: 0, w: 1280, h: 720 },
    elements,
    lines,
    changing: new Set(),
  };
}

function input(tree: PageTree, budget: number, maxChoices: number, more: Partial<PackInput> = {}): PackInput {
  return {
    tree,
    marks: new Map(),
    reading: DEFAULT_PROFILE.reading,
    texts: new Texts(DEFAULT_PROFILE.texts),
    parts: { goal: "Book 7:00 PM", values: [], run: undefined, url: tree.url, title: tree.title },
    actions: [],
    steps: NO_STEPS,
    withheld: new Set(),
    budget,
    maxChoices,
    counter: estimate(3),
    ...more,
  };
}

/** A packing, or undefined when the budget cannot hold one line. */
function tryPack(input: PackInput): Packing | undefined {
  try {
    return pack(input);
  } catch (error) {
    if (error instanceof TooBig) return undefined;
    throw error;
  }
}

const buttons = gen.int(LEAST_BUTTONS, MOST_BUTTONS);
const choices = gen.int(2, 8);
const budget = gen.int(1_500, 30_000);

/** A long viewport: 22 buttons and 220 text lines of 392 characters, under three nested regions. */
function crowded(): PageTree {
  const elements = Array.from({ length: 22 }, (_, n) => button(n + 2, `Link ${n}`));
  const lines: TreeLine[] = [];
  let parent: number | undefined;
  for (const [role, name] of [
    ["main", ""],
    ["section", "Results"],
    ["list", "Page 1"],
  ] as const) {
    lines.push({ line: { kind: "region", role, name }, depth: 0, part: "viewport", parent });
    parent = lines.length - 1;
  }
  for (const index of elements.keys()) {
    lines.push({ line: { kind: "element", element: index }, depth: 0, part: "viewport", parent });
  }
  const text = "x".repeat(392);
  for (let at = 0; at < 220; at += 1) lines.push({ line: { kind: "text", text }, depth: 0, part: "viewport", parent });
  return {
    url: "https://site.test/restaurant",
    title: "",
    scroll: { top: 0, maxTop: 0 },
    viewport: { x: 0, y: 0, w: 1280, h: 720 },
    elements,
    lines,
    changing: new Set(),
  };
}

describe("packing a step's request", () => {
  propTest(
    "asks the viewport's options exactly once over the groups, in page order",
    property(buttons, choices, budget, (count, maxChoices, limit) => {
      const tree = page(count);
      const packing = tryPack(input(tree, limit, maxChoices));
      if (packing?.kind !== "groups") return;
      const all = tryPack(input(tree, HUGE, 0));
      if (all?.kind !== "one") return;
      const reference = all.packed;
      const elementOptions = packing.groups.flatMap((group) => group.options.slice(0, group.elements));
      expect(elementOptions).toEqual(reference.options.slice(0, reference.elements));
      const fixed = reference.options.slice(reference.elements);
      for (const group of packing.groups) expect(group.options.slice(group.elements)).toEqual(fixed);
    }),
  );

  propTest(
    "a bigger budget never asks more groups, and one request stays one",
    property(buttons, choices, budget, gen.int(0, 20_000), (count, maxChoices, a, extra) => {
      const tree = page(count);
      const [small, big] = [a, a + extra];
      const one = tryPack(input(tree, small, maxChoices));
      const other = tryPack(input(tree, big, maxChoices));
      if (!one || !other) return;
      const groups = (packing: Packing) => (packing.kind === "one" ? 1 : packing.groups.length);
      expect(groups(other)).toBeLessThanOrEqual(groups(one));
      if (one.kind === "one") expect(other.kind).toBe("one");
    }),
  );

  propTest(
    "numbers a step's groups 1..of",
    property(buttons, choices, budget, (count, maxChoices, limit) => {
      const packing = tryPack(input(page(count), limit, maxChoices));
      if (packing?.kind !== "groups") return;
      for (const [at, group] of packing.groups.entries()) {
        expect(group.round).toEqual({ kind: "group", n: at + 1, of: packing.groups.length });
      }
    }),
  );

  propTest(
    "offers finalists alone, at least one, in budget",
    property(buttons, choices, budget, gen.int(1, 8), (count, maxChoices, limit, wanted) => {
      const tree = page(count);
      const packing = tryPack(input(tree, limit, maxChoices));
      if (packing?.kind !== "groups") return;
      const finalists = packing.groups.flatMap((group) => group.options.slice(0, group.elements)).slice(0, wanted);
      if (finalists.length === 0) return;
      let packed: Packed;
      try {
        packed = packFinalists(input(tree, limit, maxChoices), finalists, packing.groups.length);
      } catch (error) {
        if (error instanceof TooBig) return;
        throw error;
      }
      expect(packed.round).toEqual({ kind: "finalists", of: packing.groups.length });
      expect(packed.tokens).toBeLessThanOrEqual(limit);
      expect(packed.elements).toBeGreaterThanOrEqual(1);
      for (const option of packed.options.slice(0, packed.elements)) expect(finalists).toContain(option);
    }),
  );

  propTest(
    "writes the viewport whole when nothing limits it",
    property(buttons, (count) => {
      const packing = pack(input(page(count), HUGE, 0));
      if (packing.kind !== "one") return;
      const { written } = packing.packed;
      expect(packing.packed.round).toEqual({ kind: "whole" });
      expect(packing.packed.cut).toBe(false);
      expect(written.offered.length).toBe(page(count).elements.length);
    }),
  );

  propTest(
    "packs the same input the same",
    property(buttons, choices, budget, (count, maxChoices, limit) => {
      const packIt = () => {
        const packing = tryPack(input(page(count), limit, maxChoices));
        return packing === undefined ? "TooBig" : JSON.stringify(packing);
      };
      expect(packIt()).toBe(packIt());
    }),
  );

  it("splits a viewport whose lines add up under the budget but whose request does not", () => {
    const tree = crowded();
    const all = tryPack(input(tree, HUGE, 0));
    expect(all?.kind).toBe("one");
    const cost = (all as { packed: Packed }).packed.tokens;
    const budget = cost - 1;
    const packing = tryPack(input(tree, budget, 0));
    // What main sent as one over-budget request, and the throwing check refused, is now asked in groups.
    expect(packing?.kind).toBe("groups");
    if (packing?.kind !== "groups") return;
    for (const group of packing.groups) expect(group.tokens).toBeLessThanOrEqual(budget);
  });

  propTest(
    "stays in budget, or throws TooBig",
    property(buttons, choices, budget, (count, maxChoices, limit) => {
      const packing = tryPack(input(page(count), limit, maxChoices));
      if (!packing) return;
      const packed = packing.kind === "one" ? [packing.packed] : packing.groups;
      for (const request of packed) expect(request.tokens).toBeLessThanOrEqual(limit);
    }),
  );

  propTest(
    "throws TooBig only where a smaller budget already could not pack",
    property(buttons, choices, budget, gen.int(0, 20_000), (count, maxChoices, small, extra) => {
      const tree = page(count);
      const one = tryPack(input(tree, small, maxChoices));
      if (!one) return;
      expect(tryPack(input(tree, small + extra, maxChoices))).toBeDefined();
    }),
  );

  propTest(
    "gives the newest actions at least, and never more than kept",
    property(buttons, budget, gen.int(0, 12), (count, limit, kept) => {
      const actions = Array.from({ length: kept }, (_, at) => `CLICK ${at + 2} button ${at}`);
      const packing = tryPack(input(page(count), limit, 0, { actions }));
      if (packing?.kind !== "one") return;
      const newest = Math.min(DEFAULT_PROFILE.reading.recentActionsFirst, actions.length);
      expect(packing.packed.actionsGiven).toBeGreaterThanOrEqual(newest);
      expect(packing.packed.actionsGiven).toBeLessThanOrEqual(actions.length);
    }),
  );
});
