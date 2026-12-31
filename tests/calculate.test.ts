import { describe, it, expect } from "vitest";
import { calculate } from "@/calculate";

describe("calculate", () => {
  it.each([
    ["42", 42],
    ["10 + 5 * 2", 20],
    ["(10 + 5) * 2", 30],
    ["100 - 20 - 5", 75],
    ["100 / 5 / 2", 10],
    ["2 * (3 + (4 - 1)) / 4", 3],
    ["-5 + 10", 5],
    ["10 - -3", 13],
    ["-(2 + 3)", -5],
    ["2 * -3", -6],
    [".5 + 1.", 1.5],
    ["  7  ", 7],
    // JavaScript reads a leading zero as octal, so this used to give 8.
    ["010", 10],
    ["007.50", 7.5],
  ])("%s = %d", (expression, result) => {
    expect(calculate(expression)).toBeCloseTo(result, 10);
  });

  it.each(["", "   ", "+", "5 +", "* 5", "5 5", "1.2.3", "(1 + 2", "1 + 2)", "()", "5 ()", "2(3)", "2 ** 3", "10 // 2", "1 / 0", "0 / 0", ".", "abc", "1; 2"])(
    "refuses %j",
    (expression) => {
      expect(calculate(expression)).toBeNull();
    }
  );

  it("refuses a sum that is far too long instead of failing", () => {
    expect(calculate("1" + "+1".repeat(400))).toBe(401);
    for (const text of ["-".repeat(50_000) + "1", "(".repeat(50_000)]) expect(calculate(text)).toBeNull();
  });

  it("agrees with JavaScript on random sums", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const make = (depth: number): string => {
      const pick = depth > 3 ? 0 : random(5);
      if (pick === 0) return `${random(999) + 1}.${random(100)}`;
      if (pick === 1) return `(${make(depth + 1)})`;
      if (pick === 2) return `-(${make(depth + 1)})`;
      return `${make(depth + 1)} ${"+-*/"[random(4)]} ${make(depth + 1)}`;
    };
    for (let i = 0; i < 2000; i++) {
      const expression = make(0);
      const expected: number = new Function(`return ${expression}`)();
      expect(calculate(expression), expression).toBe(Number.isFinite(expected) ? expected : null);
    }
  });
});
