/** Review dials must keep their default unless the URL really sets them. */

import { describe, expect, it } from "vitest";
import { urlNumber } from "./urlNumber";

describe("urlNumber", () => {
  it("uses the default when the dial is absent or blank, even if 0 is allowed", () => {
    expect(urlNumber("killHold", 1, 0, 1, "")).toBe(1);
    expect(urlNumber("killHold", 1, 0, 1, "?theme=coliseum")).toBe(1);
    expect(urlNumber("killHold", 1, 0, 1, "?killHold=")).toBe(1);
  });

  it("reads a value in range, including 0", () => {
    expect(urlNumber("killHold", 1, 0, 1, "?killHold=0")).toBe(0);
    expect(urlNumber("killHold", 1, 0, 1, "?killHold=0.5")).toBe(0.5);
  });

  it("ignores values that are out of range or not numbers", () => {
    expect(urlNumber("tile", 1.75, 1, 4, "?tile=9")).toBe(1.75);
    expect(urlNumber("tile", 1.75, 1, 4, "?tile=wide")).toBe(1.75);
  });
});
