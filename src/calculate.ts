/**
 * Works out a sum typed into an amount field, such as "10 + 5 * (2 - 1)".
 * Knows numbers, + - * / and brackets. Returns null if it isn't a valid sum.
 */
export function calculate(expression: string): number | null {
  const tokens = expression.match(/\d+\.?\d*|\.\d+|[-+*/()]|\S/g) ?? [];
  if (tokens.length > 1000) return null; // Deeply nested brackets would overflow the stack
  let position = 0;
  const next = (...options: string[]) => (options.includes(tokens[position]) ? tokens[position++] : null);

  function sum(): number {
    let total = product();
    for (let op = next("+", "-"); op; op = next("+", "-")) total += op === "+" ? product() : -product();
    return total;
  }
  function product(): number {
    let total = value();
    for (let op = next("*", "/"); op; op = next("*", "/")) total = op === "*" ? total * value() : total / value();
    return total;
  }
  // NaN marks anything unexpected, and spreads through the rest of the sum.
  function value(): number {
    const sign = next("+", "-");
    if (sign) return sign === "-" ? -value() : value();
    if (next("(")) {
      const inner = sum();
      return next(")") ? inner : NaN;
    }
    const token = tokens[position++] ?? "";
    return /\d/.test(token) ? Number(token) : NaN;
  }

  const result = sum();
  return position === tokens.length && Number.isFinite(result) ? result : null;
}
