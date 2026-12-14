export interface AuthorizationContext {
  clientId: string;
  clientName: string;
  scopes: string[];
  resources: string[];
  redirectUri?: string;
  redirectOrigin?: string;
  userCode?: string;
}

export async function browserAuth<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      result.error?.message ??
        result.error_description ??
        result.message ??
        "Authorization could not be completed. Start again from the requesting application.",
    );
  return result as T;
}

/** Only product/device/invitation pages are valid local post-login destinations, never arbitrary URLs. */
export function signInDestination(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  )
    return "/app";
  const parsed = new URL(value, "https://studio.invalid");
  return parsed.origin === "https://studio.invalid" &&
    (parsed.pathname === "/app" ||
      parsed.pathname.startsWith("/app/") ||
      parsed.pathname === "/device" ||
      parsed.pathname === "/accept-invitation")
    ? `${parsed.pathname}${parsed.search}${parsed.hash}`
    : "/app";
}
