/**
 * Circles as tear properties: the loop detector is driven by arbitrary tapes of
 * steps and readings, and the invariants are the ones its doc states as facts
 * rather than examples -
 *
 * - a count of arrivals is never more than the steps that ended on that state;
 * - a scroll or a refused step is never an arrival;
 * - a round is 2 to 4 steps taken twice at least, over 6 steps at least;
 * - the same steps on a page that never changes make a round of 2 as soon as
 *   the latest 6 steps repeat;
 * - a fresh word past the first round breaks it;
 * - working through a list of distinct items is no circle, the same item again is;
 * - the same tape always counts the same arrivals.
 */

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect } from "vitest";
import * as actions from "../../src/contracts/actions.ts";
import type { Element, PageTree, TreeLine } from "../../src/reading/tree.ts";
import { Keep } from "../../src/reading/tree.ts";
import { Circles } from "../../src/run/circles.ts";
import type { Taken } from "../../src/run/history.ts";
import { takenOn, takenOnPage } from "../../src/run/history.ts";
import type { Reading } from "../../src/run/page.ts";

/** The steps a round needs at least, over 2 rounds at least (circles.ts). */
const LEAST_ROUND_STEPS = 6;

function element(number: number, role: string, name: string): Element {
  return {
    number,
    binding: { session: "", target: "", backendNodeId: number },
    role,
    axRole: role,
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

/** A page of elements, lines of text after them. */
function page(elements: Element[], texts: string[] = []): PageTree {
  const line = (of: TreeLine["line"]): TreeLine => ({ line: of, depth: 0, part: "viewport", parent: undefined });
  return {
    url: "https://site.test/",
    title: "",
    scroll: { top: 0, maxTop: 0 },
    viewport: { x: 0, y: 0, w: 1280, h: 720 },
    elements,
    lines: [
      ...elements.map((_, index) => line({ kind: "element", element: index })),
      ...texts.map((text) => line({ kind: "text", text })),
    ],
    changing: new Set(),
  };
}

/** A page read in the state its own content names, nothing on it changing by itself. */
function reading(tree: PageTree): Reading {
  const state = JSON.stringify([tree.elements.map((each) => each.name), tree.lines.map(({ line }) => line)]);
  return { tree, state, steady: state };
}

/** A run as the circles take it: a page read, then each step taken on the page read last and the page read after it. */
function replay(circles: Circles, first: Reading, steps: readonly (readonly [Taken, Reading])[]): void {
  circles.read(first);
  let on = first;
  for (const [taken, after] of steps) {
    circles.took(taken, on, after);
    circles.read(after);
    on = after;
  }
}

const click = (tree: PageTree, at: number) => takenOn(actions.CLICK, tree.elements[at]!);
const scroll = takenOnPage(actions.SCROLL_DOWN);
const back = takenOnPage(actions.BACK);

const home = page([element(2, "button", "Show sizes"), element(3, "link", "Next")]);
const details = page([element(4, "button", "Close")], ["Warranty"]);
const homeRead = reading(home);
const detailsRead = reading(details);

/** A step of a tape: what is taken, and the page read after it. */
const move = gen.record({
  op: gen.constantFrom("click", "back", "scroll", "refuse", "fresh"),
  at: gen.int(0, 3),
  fresh: gen.int(1, 9),
});

/** A tape run from `home`, each step's page built from the move so states stay content-true. */
function tape(steps: readonly { op: string; at: number; fresh: number }[]): (readonly [Taken, Reading])[] {
  return steps.map((step): readonly [Taken, Reading] => {
    switch (step.op) {
      case "click":
        return [click(home, step.at % home.elements.length), step.at % 2 === 0 ? homeRead : detailsRead];
      case "back":
        return [back, homeRead];
      case "scroll":
        return [scroll, homeRead];
      case "refuse":
        return [{ ...click(home, 0), done: false, note: "covered by dialog Cookies" }, homeRead];
      default:
        return [click(home, 0), reading(page(home.elements, [`item ${step.fresh}`]))];
    }
  });
}

describe("the arrivals", () => {
  propTest(
    "count no more steps than ended on the state",
    property(gen.array(move, { maxLength: 8 }), (steps) => {
      const taken = tape(steps);
      const circles = new Circles();
      replay(circles, homeRead, taken);
      for (const state of [homeRead, detailsRead]) {
        const ended = taken.filter(([, after]) => after.steady === state.steady).length;
        expect(circles.arrivals(state)).toBeLessThanOrEqual(ended);
      }
    }),
  );

  propTest(
    "count no scroll and no refused step",
    property(gen.array(gen.constantFrom("scroll", "refuse"), { minLength: 1, maxLength: 8 }), (ops) => {
      const circles = new Circles();
      replay(circles, homeRead, tape(ops.map((op) => ({ op, at: 0, fresh: 1 }))));
      expect(circles.arrivals(homeRead)).toBe(0);
      expect(circles.arrivals(detailsRead)).toBe(0);
    }),
  );

  propTest(
    "count a return to a list past a distinct item as none, and past the same item again as one",
    property(gen.uniqueArray(gen.string({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 4 }), (items) => {
      const list = page([element(2, "link", "View details")]);
      const listRead = reading(list);
      const item = (name: string) => reading(page([element(9, "button", "Add to cart")], [name]));
      const circles = new Circles();
      const steps: (readonly [Taken, Reading])[] = [];
      for (const name of items) steps.push([click(list, 0), item(name)], [back, listRead]);
      replay(circles, listRead, steps);
      expect(circles.arrivals(listRead)).toBe(0);

      const again = new Circles();
      replay(again, listRead, [
        [click(list, 0), item(items[0]!)],
        [back, listRead],
        [click(list, 0), item(items[0]!)],
        [back, listRead],
      ]);
      expect(again.arrivals(listRead)).toBe(1);
    }),
  );

  propTest(
    "count the same on the same tape",
    property(gen.array(move, { maxLength: 8 }), (steps) => {
      const taken = tape(steps);
      const [one, other] = [new Circles(), new Circles()];
      replay(one, homeRead, taken);
      replay(other, homeRead, taken);
      for (const state of [homeRead, detailsRead]) expect(one.arrivals(state)).toBe(other.arrivals(state));
    }),
  );
});

describe("a round of steps", () => {
  propTest(
    "is 2 to 4 steps, taken twice at least, over 6 steps at least",
    property(gen.array(move, { maxLength: 8 }), gen.int(0, 1), (steps, at) => {
      const circles = new Circles();
      replay(circles, homeRead, tape(steps));
      const round = circles.round(at === 0 ? home : details, `CLICK ${at + 2}`);
      if (!round) return;
      expect(round.steps).toBeGreaterThanOrEqual(2);
      expect(round.steps).toBeLessThanOrEqual(4);
      expect(round.rounds).toBeGreaterThanOrEqual(2);
      expect(round.steps * round.rounds).toBeGreaterThanOrEqual(LEAST_ROUND_STEPS);
    }),
  );

  propTest(
    "is the shortest round once the latest 6 steps alternate",
    property(gen.int(0, 4), (pairs) => {
      const on = reading(home);
      const circles = new Circles();
      // Two steps taken in turn: a round of one step alone is no round.
      const steps = Array.from({ length: pairs * 2 }, (_, at) => [click(home, at % 2), on] as const);
      replay(circles, on, steps);
      const round = circles.round(home, "CLICK 2");
      if (steps.length + 1 >= LEAST_ROUND_STEPS) expect(round).toEqual({ steps: 2, rounds: 3 });
      else expect(round).toBeUndefined();
    }),
  );

  propTest(
    "is never one step alone, taken again and again",
    property(gen.int(0, 9), (count) => {
      const on = reading(home);
      const circles = new Circles();
      replay(
        circles,
        on,
        Array.from({ length: count }, () => [click(home, 0), on] as const),
      );
      expect(circles.round(home, "CLICK 2")).toBeUndefined();
    }),
  );

  propTest(
    "is broken by a word new to the run past its first round",
    property(gen.int(0, 9), (count) => {
      const circles = new Circles();
      // Two steps taken in turn, each page showing a word the run had not read: the round repeats, but gets on.
      replay(
        circles,
        homeRead,
        Array.from(
          { length: LEAST_ROUND_STEPS + count },
          (_, at) => [click(home, at % 2), reading(page(home.elements, [`item ${at}`]))] as const,
        ),
      );
      expect(circles.round(home, "CLICK 2")).toBeUndefined();
    }),
  );
});
