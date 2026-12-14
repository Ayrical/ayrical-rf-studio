import type { ReactNode } from "react";
import { SiteHeader } from "./SiteHeader";

export function AccountPage({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <>
      <SiteHeader>
        <span />
      </SiteHeader>
      <main className="signin account-page">
        <p className="kicker">Ayrical RF Studio server</p>
        <h1>{title}</h1>
        {children}
      </main>
    </>
  );
}
