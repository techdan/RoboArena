"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { PlanIntel } from "../../../planner/intel/planIntel";
import type { InspectedTile } from "./inspectedTile";
import { TileInspector } from "./TileInspector";

const nothing = () => null;

/** The tile details that follow the pointer. */
export function InspectedTileCard({
  inspected,
  intel,
  selectedRobotId,
  sightOn,
  onToggleSight,
}: {
  readonly inspected: InspectedTile;
  readonly intel: PlanIntel;
  readonly selectedRobotId: string | null;
  readonly sightOn: boolean;
  readonly onToggleSight: () => void;
}) {
  const tile = useSyncExternalStore(inspected.subscribe, inspected.get, nothing);
  const report = useMemo(
    () => (tile === null ? null : intel.inspect(tile, selectedRobotId)),
    [intel, selectedRobotId, tile],
  );
  if (report === null) return null;
  return (
    <TileInspector
      report={report}
      robotName={selectedRobotId === null ? null : (intel.names.get(selectedRobotId) ?? null)}
      sightOn={sightOn}
      onToggleSight={onToggleSight}
      onClose={inspected.clear}
    />
  );
}
