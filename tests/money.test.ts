import { describe, expect, test } from "bun:test";
import {
  allocateLargestRemainder,
  formatCents,
  formatCentsCompact,
  parseCents,
} from "../src/shared/money.ts";

describe("parseCents", () => {
  test("parses decimals into integer cents", () => {
    expect(parseCents("12.34")).toBe(1234);
    expect(parseCents("-12.3")).toBe(-1230);
    expect(parseCents("1200")).toBe(120000);
    expect(parseCents("$5.07")).toBe(507);
    expect(parseCents("-$5.07")).toBe(-507);
    expect(parseCents("0.00")).toBe(0);
    expect(parseCents(".50")).toBe(50);
    expect(parseCents(".5")).toBe(50);
    expect(parseCents("-.05")).toBe(-5);
  });
  test("rejects anything that is not an exact two-place decimal", () => {
    for (const bad of [
      "1.234",
      "1e3",
      "1,000.00",
      "abc",
      "",
      "--1",
      "0x10",
      "12.",
      ".",
      "-.",
      ".505",
      "NaN",
      "99999999999",
    ]) {
      expect(parseCents(bad)).toBeNull();
    }
  });
  test("never produces a non-integer", () => {
    for (const v of ["0.1", "0.2", "19.99", "-0.07", "123456.78"]) {
      expect(Number.isSafeInteger(parseCents(v))).toBe(true);
    }
    expect((parseCents("0.1") ?? Number.NaN) + (parseCents("0.2") ?? Number.NaN)).toBe(30);
  });
  test("formatCents and formatCentsCompact", () => {
    expect(formatCents(-123456)).toBe("-$1,234.56");
    expect(formatCents(5, { signed: true })).toBe("+$0.05");
    expect(formatCentsCompact(1234567)).toBe("$12k");
    expect(formatCentsCompact(150000)).toBe("$1.5k");
  });
});

describe("allocateLargestRemainder", () => {
  test("parts always sum exactly to the total", () => {
    for (const total of [1, 2, 100, 101, 9999, -9999, -1, 0, 33333]) {
      for (const weights of [[1], [1, 1], [1, 1, 1], [34, 22, 18, 8, 12, 6], [3, 0, 7]]) {
        const parts = allocateLargestRemainder(total, weights);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
        expect(parts.every((p) => Number.isSafeInteger(p))).toBe(true);
      }
    }
  });
  test("is deterministic and favours earlier indexes on ties", () => {
    expect(allocateLargestRemainder(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocateLargestRemainder(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
  });
  test("rejects invalid input", () => {
    expect(() => allocateLargestRemainder(1.5, [1])).toThrow();
    expect(() => allocateLargestRemainder(100, [])).toThrow();
    expect(() => allocateLargestRemainder(100, [0, 0])).toThrow();
    expect(() => allocateLargestRemainder(100, [-1, 2])).toThrow();
  });
});
