/** Board-first camera framing for boards larger than the view. */

export interface GroundPoint {
  readonly x: number;
  readonly z: number;
}

/**
 * Where to aim the camera to show `focus` without looking past the board edge:
 * the focus, clamped so the visible half-extents stay on the board. An axis on
 * which the view is wider than the board centres on the board instead.
 */
export const boardFocus = (
  focus: GroundPoint,
  board: { readonly width: number; readonly height: number },
  half: GroundPoint,
): GroundPoint => {
  const clampAxis = (value: number, size: number, extent: number) =>
    extent * 2 >= size ? size / 2 : Math.min(size - extent, Math.max(extent, value));
  return {
    x: clampAxis(focus.x, board.width, half.x),
    z: clampAxis(focus.z, board.height, half.z),
  };
};
