import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Kept on this device only: the host last started on, recent folders per host (newest first),
// and the agent last started per host.
export const launcherPrefs = defineSettings({
  id: "launcher",
  scope: "device",
  version: 1,
  schema: z.object({
    lastHost: z.string().nullable().default(null),
    recents: z.record(z.string(), z.array(z.string())).default({}),
    lastAgent: z.record(z.string(), z.string()).default({}),
  }),
});
