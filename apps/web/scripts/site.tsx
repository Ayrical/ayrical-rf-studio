import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import Landing from "../src/pages/Landing";

export function renderSite(base: string) {
  return renderToStaticMarkup(
    <MemoryRouter basename={base} initialEntries={[base]}>
      <Landing />
    </MemoryRouter>,
  );
}
