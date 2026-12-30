/** Which edits of a plan are heard: an order added, an order refused, and undo. */

import type { TurnOrders } from "../../engine/types";
import type { InterfaceSound } from "./useSound";

const orderCount = (orders: TurnOrders): number =>
  orders.timelines.reduce((count, timeline) => count + timeline.segments.length, 0);

/** The planner drops an order that cannot follow the ones before it, so adding can fail. */
export const soundForAdding = (before: TurnOrders, after: TurnOrders): InterfaceSound =>
  orderCount(after) > orderCount(before) ? "order-added" : "not-allowed";

/** Ctrl+Z works with nothing left to undo; that press changes nothing and stays silent. */
export const soundForHistory = (
  type: "undo" | "redo",
  before: TurnOrders,
  after: TurnOrders,
): InterfaceSound | null => (type === "undo" && after !== before ? "undo" : null);
