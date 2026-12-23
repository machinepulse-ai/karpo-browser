/**
 * stateOf / steadyStateOf as tear properties: the page state is an identity,
 * so the facts are checked as equalities and inequalities between hashes of
 * trees that differ in exactly one documented way.
 */

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect } from "vitest";
import { stateOf, steadyStateOf } from "../../src/reading/state.ts";
import type { Element, PageTree } from "../../src/reading/tree.ts";
import { Keep } from "../../src/reading/tree.ts";

function element(node: number, role: string, name: string): Element {
  return {
    number: node,
    binding: { session: "", target: "", backendNodeId: node },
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

/** A page of element lines, then text lines; `changing` marks line indexes. */
function page(spec: { elements: Element[]; texts?: string[]; changing?: number[]; scrollTop?: number }): PageTree {
  const texts = spec.texts ?? [];
  const lines = [
    ...spec.elements.map((_, element) => ({
      line: { kind: "element" as const, element },
      depth: 0,
      part: "viewport" as const,
      parent: undefined,
    })),
    ...texts.map((text) => ({
      line: { kind: "text" as const, text },
      depth: 0,
      part: "viewport" as const,
      parent: undefined,
    })),
  ];
  return {
    url: "https://site.test/",
    title: "",
    scroll: { top: spec.scrollTop ?? 0, maxTop: 2400 },
    viewport: { x: 0, y: 0, w: 1280, h: 720 },
    elements: spec.elements,
    lines,
    changing: new Set(spec.changing ?? []),
  };
}

const names = ["Trail runner", "Road racer", "Add to cart", ""];

describe("page state", () => {
  propTest(
    "a scroll is no new state",
    property(gen.int(0, 2000), gen.array(gen.constantFrom(...names), { maxLength: 4 }), (top, labels) => {
      const elements = labels.map((label, i) => element(i + 1, "link", label));
      const at = page({ elements });
      expect(stateOf(page({ elements, scrollTop: top }))).toBe(stateOf(at));
      expect(steadyStateOf(page({ elements, scrollTop: top }))).toBe(steadyStateOf(at));
    }),
  );

  propTest(
    "the order of the elements is no new state",
    property(gen.uniqueArray(gen.constantFrom(...names), { maxLength: 4 }), (labels) => {
      const elements = labels.map((label, i) => element(i + 1, "link", label));
      const shuffled = [...elements].reverse();
      const tree = page({ elements: shuffled });
      // Remap the element lines to the shuffled indexes, as a real reading would.
      tree.lines = tree.lines.map(({ line, ...rest }) =>
        line.kind === "element"
          ? { ...rest, line: { kind: "element", element: elements.indexOf(shuffled[line.element]!) } }
          : { ...rest, line },
      );
      expect(stateOf(tree)).toBe(stateOf(page({ elements })));
    }),
  );

  propTest(
    "with nothing changing, the steady state is the state",
    property(
      gen.array(gen.constantFrom(...names), { maxLength: 4 }),
      gen.array(gen.string({ maxLength: 6 }), { maxLength: 3 }),
      (labels, texts) => {
        const tree = page({ elements: labels.map((label, i) => element(i + 1, "link", label)), texts });
        expect(steadyStateOf(tree)).toBe(stateOf(tree));
      },
    ),
  );

  propTest(
    "a changing line's own content does not move the steady state",
    property(
      gen.array(gen.constantFrom(...names), { minLength: 1, maxLength: 4 }),
      gen.string({ maxLength: 6 }),
      gen.string({ maxLength: 6 }),
      (labels, a, b) => {
        const elements = labels.map((label, i) => element(i + 1, "link", label));
        const changing = elements.length; // the first text line
        const one = page({ elements, texts: [a], changing: [changing] });
        const other = page({ elements, texts: [b], changing: [changing] });
        expect(steadyStateOf(one)).toBe(steadyStateOf(other));
        if (a !== b) expect(stateOf(one)).not.toBe(stateOf(other));
      },
    ),
  );
});
