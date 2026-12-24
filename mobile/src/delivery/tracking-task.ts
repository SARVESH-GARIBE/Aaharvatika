import * as TaskManager from "expo-task-manager";
import type { LocationObject } from "expo-location";
import { handleLocations, LOCATION_TASK } from "./tracking";

/**
 * The background location task. It MUST be defined at the top level of a module the app always loads (app/_layout.tsx
 * imports this file), because Android can start the app's JavaScript just to deliver a fix.
 */
if (!TaskManager.isTaskDefined(LOCATION_TASK)) {
  TaskManager.defineTask<{ locations: LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
    if (error || !data) return;
    try {
      await handleLocations(data.locations);
    } catch {
      // A task must never throw: the queue keeps the fixes and the next fix tries again.
    }
  });
}
