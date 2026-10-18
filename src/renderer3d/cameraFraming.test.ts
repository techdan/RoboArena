import { describe, expect, it } from "vitest";
import { boardFocus } from "./cameraFraming";

describe("boardFocus", () => {
  const board = { width: 24, height: 24 };

  it("centres on the focus when the view fits well inside the board", () => {
    expect(boardFocus({ x: 12, z: 12 }, board, { x: 5, z: 4 })).toEqual({ x: 12, z: 12 });
  });

  it("stops at the board edge so a corner focus never shows the stands", () => {
    expect(boardFocus({ x: 1, z: 23 }, board, { x: 5, z: 4 })).toEqual({ x: 5, z: 20 });
  });

  it("centres an axis on the board when the view is wider than the board", () => {
    expect(boardFocus({ x: 2, z: 2 }, board, { x: 15, z: 4 })).toEqual({ x: 12, z: 4 });
  });
});
