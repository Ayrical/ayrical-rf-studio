import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { InstanceMode } from "./detect";

const InstanceModeContext = createContext<InstanceMode | undefined>(undefined);

/**
 * Identifies the serving origin once per app mount and shares the answer with every route.
 *
 * The detector (and the zod schema it validates with) is a separate chunk, so the landing page's
 * entry chunk stays React, the router and the page. Until the answer arrives the mode is
 * `undefined`; nothing account- or server-specific renders before then.
 */
export function InstanceModeProvider({ children }: { readonly children: ReactNode }) {
  const [mode, setMode] = useState<InstanceMode>();
  useEffect(() => {
    let current = true;
    import("./detect")
      .then(({ detectInstanceMode }) => detectInstanceMode())
      .then(
        (detected) => {
          if (current) setMode(detected);
        },
        () => {
          if (current) setMode({ kind: "local", reason: "network-error" });
        },
      );
    return () => {
      current = false;
    };
  }, []);
  return <InstanceModeContext.Provider value={mode}>{children}</InstanceModeContext.Provider>;
}

/** The detected mode, or `undefined` while the origin is still being identified. */
export function useInstanceMode(): InstanceMode | undefined {
  return useContext(InstanceModeContext);
}
