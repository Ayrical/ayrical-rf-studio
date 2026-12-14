import type { MeResponse } from "@ayrical-rf/cloud-api";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { fetchMe, isUnauthorized } from "./api/client";

export type SessionState =
  | { readonly status: "loading" }
  | { readonly status: "signed-in"; readonly me: MeResponse }
  | { readonly status: "signed-out"; readonly reason?: string };

interface SessionValue {
  readonly state: SessionState;
  /** Re-reads `/api/v1/me`; called after sign-in and after any 401 elsewhere. */
  readonly refresh: () => Promise<void>;
  readonly forgetSession: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

/**
 * Identity comes from `/api/v1/me`, not from the auth client's session endpoint:
 * `me` is the one response that carries the organizations and roles every
 * signed-in screen needs, so a session that cannot read it is not usable here.
 */
export function SessionProvider({ children }: { readonly children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading" });

  const refresh = useCallback(async () => {
    try {
      setState({ status: "signed-in", me: await fetchMe() });
    } catch (error) {
      if (isUnauthorized(error)) {
        setState({ status: "signed-out" });
        return;
      }
      setState({
        status: "signed-out",
        reason:
          error instanceof Error
            ? error.message
            : "Your account could not be loaded. Try signing in again.",
      });
    }
  }, []);

  const forgetSession = useCallback(() => setState({ status: "signed-out" }), []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <SessionContext.Provider value={{ state, refresh, forgetSession }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside a SessionProvider");
  return value;
}

/** The signed-in person, or a thrown error — for screens already behind the gate. */
export function useSignedInSession(): MeResponse {
  const { state } = useSession();
  if (state.status !== "signed-in")
    throw new Error("useSignedInSession must be used inside a signed-in route");
  return state.me;
}
