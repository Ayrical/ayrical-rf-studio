import type { ReactNode } from "react";
import { Link } from "react-router";
import { BrandMark, Wordmark } from "./Brand";

export function SiteHeader({ children }: { readonly children?: ReactNode }) {
  return (
    <header className="site-header">
      <Link className="wordmark" to="/">
        <BrandMark />
        <Wordmark />
      </Link>
      {children ?? (
        <nav>
          <a className="button button--quiet" href="/sign-in">
            Sign in
          </a>
        </nav>
      )}
    </header>
  );
}
