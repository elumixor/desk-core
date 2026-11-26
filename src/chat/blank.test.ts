import { describe, expect, test } from "bun:test";
import { isBlank } from "./blank";

describe("composer blank", () => {
  test("an empty box or the browser's lone placeholder break is blank", () => {
    expect(isBlank("", 0, false)).toBe(true);
    expect(isBlank(" ", 0, false)).toBe(true);
    expect(isBlank("\n", 0, false)).toBe(true);
    expect(isBlank("", 1, false)).toBe(true);
  });

  test("blank lines he typed are kept, so the box grows by each", () => {
    // Shift+Enter in an empty plaintext-only box: Chrome writes "\n\n" (the line plus its placeholder).
    expect(isBlank("\n\n", 0, false)).toBe(false);
    expect(isBlank("\n\n\n", 0, false)).toBe(false);
    expect(isBlank("", 2, false)).toBe(false);
    expect(isBlank("\n", 1, false)).toBe(false);
  });

  test("text or a chip is never blank", () => {
    expect(isBlank("a", 0, false)).toBe(false);
    expect(isBlank("", 0, true)).toBe(false);
  });
});
