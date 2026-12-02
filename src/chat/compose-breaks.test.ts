import { describe, expect, test } from "bun:test";

describe("composer line breaks", () => {
  test("the box is never normalized, so Chrome's line-break placeholder stays its own node", async () => {
    const source = await Bun.file(new URL("./Compose.svelte", import.meta.url)).text();
    expect(source).not.toMatch(/\.normalize\(\)/);
  });
});
