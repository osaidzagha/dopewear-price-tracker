import { describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ pool: {} }));

import { buildCategoryPatterns, singular } from "./productController";

const matches = (search: string, name: string) => {
  const { include, exclude } = buildCategoryPatterns(search);
  const head = name.toLowerCase().split(" with ")[0];
  return (
    new RegExp(include!).test(head) &&
    !(exclude && new RegExp(exclude).test(head))
  );
};

describe("category search", () => {
  it("matches any of the words, singular or plural", () => {
    const coats = "coat overcoat trench parka";
    expect(matches(coats, "Long double-breasted trench coat")).toBe(true);
    expect(matches(coats, "Nappa leather parkas")).toBe(true);
    expect(matches(coats, "Striped shirt")).toBe(false);
  });

  it("only matches whole words", () => {
    expect(matches("hat cap", "Flowing asymmetric cape")).toBe(false);
    expect(matches("bucket-hat", "Woven paper bucket hat")).toBe(true);
  });

  it("leaves out products that are really something else", () => {
    expect(matches("belt suspender", "Long jumpsuit with belt")).toBe(false);
    expect(matches("top shirt", "Linen shirt dress")).toBe(false);
    expect(matches("suit blazer", "Asymmetric swimsuit")).toBe(false);
  });

  it("ignores an empty search", () => {
    expect(buildCategoryPatterns("  ")).toEqual({ include: null, exclude: null });
  });

  it("makes words singular", () => {
    expect(["bags", "dresses", "dress", "shorts", "watches"].map(singular)).toEqual(
      ["bag", "dress", "dress", "shorts", "watch"],
    );
  });
});
