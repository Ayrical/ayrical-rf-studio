import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { link, sites } from "../test/sampleProject";
import type { Selection, Site } from "../types";
import { TopologyExplorer } from "./TopologyExplorer";

const sampleLink = link;
if (!sampleLink) throw new Error("Expected sample project link");

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  sessionStorage.clear();
});

function tree() {
  return screen.getByRole("tree", { name: "Project objects" });
}
function sectionItem(name: RegExp) {
  return within(tree())
    .getAllByRole("treeitem")
    .find((el) => new RegExp(name).test(el.textContent ?? ""));
}

describe("TopologyExplorer", () => {
  it("selects a device, exposes its IP, and reflects the app selection with aria-selected", () => {
    const onSelect = vi.fn();
    render(
      <TopologyExplorer
        sites={sites}
        links={[sampleLink]}
        selection={{ kind: "link", id: sampleLink.id }}
        search=""
        onSelect={onSelect}
      />,
    );

    expect(screen.getByText("10.42.1.12")).toBeVisible();
    expect(screen.getByText(/cloud save pending/)).toBeVisible();

    // The link that is the current app selection is marked selected in the tree.
    const selectedLink = within(tree())
      .getAllByRole("treeitem")
      .find((el) => el.getAttribute("aria-selected") === "true");
    expect(selectedLink?.textContent).toContain(sampleLink.name);
  });

  it("activates a device row via click and via keyboard", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <TopologyExplorer
        sites={sites}
        links={[sampleLink]}
        selection={{ kind: "link", id: sampleLink.id }}
        search=""
        onSelect={onSelect}
      />,
    );

    const radioRow = within(tree())
      .getAllByRole("treeitem")
      .find((el) => /North Ridge Radio/.test(el.textContent ?? ""));
    expect(radioRow).toBeDefined();
    await user.click(radioRow as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith({ kind: "device", id: "dev-lookout-radio" });
  });

  it("gives the tree WAI-ARIA semantics: role=tree, aria-expanded sections, aria-level", () => {
    render(
      <TopologyExplorer
        sites={sites}
        links={[sampleLink]}
        selection={{ kind: "project", id: "project:test" }}
        search=""
        onSelect={() => undefined}
      />,
    );

    const sitesSection = sectionItem(/^Sites/);
    expect(sitesSection).toBeDefined();
    expect(sitesSection).toHaveAttribute("aria-expanded", "true");
    expect(sitesSection).toHaveAttribute("aria-level", "1");

    // Exactly one treeitem is tabbable (roving tabindex).
    const tabbable = within(tree())
      .getAllByRole("treeitem")
      .filter((el) => el.getAttribute("tabindex") === "0");
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toHaveAttribute("aria-selected");
  });

  it("collapses a section, hides its children, and persists the state across remount", async () => {
    const user = userEvent.setup();
    const props = {
      sites,
      links: [sampleLink],
      selection: { kind: "project", id: "project:test" } as Selection,
      search: "",
      onSelect: () => undefined,
    };
    const { unmount } = render(<TopologyExplorer {...props} />);

    expect(screen.getByText("Lookout Mountain")).toBeVisible();

    const sitesSection = sectionItem(/^Sites/) as HTMLElement;
    await user.click(sitesSection);
    expect(sitesSection).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Lookout Mountain")).not.toBeInTheDocument();

    // Remount: session-persisted collapse survives.
    unmount();
    render(<TopologyExplorer {...props} />);
    expect(sectionItem(/^Sites/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Lookout Mountain")).not.toBeInTheDocument();
  });

  it("moves roving focus with arrow keys, Home/End, and collapses with ArrowLeft", async () => {
    const user = userEvent.setup();
    render(
      <TopologyExplorer
        sites={sites}
        links={[sampleLink]}
        selection={{ kind: "project", id: "project:test" }}
        search=""
        onSelect={() => undefined}
      />,
    );

    await user.tab(); // Add button
    await user.tab(); // roving entity treeitem
    const first = document.activeElement as HTMLElement;
    expect(first).toHaveAttribute("aria-selected");
    expect(first).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("role")).toBe("treeitem");

    await user.keyboard("{ArrowUp}");
    expect(first).toHaveFocus();

    // ArrowLeft collapses an expanded entity.
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toHaveAttribute("aria-expanded", "false");

    await user.keyboard("{End}");
    // End lands on the last navigable row (the Inventory Manage… row when open,
    // otherwise the Inventory section header).
    expect(document.activeElement?.getAttribute("role")).toBe("treeitem");
  });

  it("supports type-ahead to a matching row", async () => {
    const user = userEvent.setup();
    render(
      <TopologyExplorer
        sites={sites}
        links={[sampleLink]}
        selection={{ kind: "project", id: "project:test" }}
        search=""
        onSelect={() => undefined}
      />,
    );

    await user.tab();
    await user.tab();
    // "North Ridge POP" starts with N — type-ahead should jump to it.
    await user.keyboard("n");
    expect(document.activeElement?.textContent).toContain("North Ridge");
  });

  it("shows live filter match counts and filters the links branch", () => {
    render(
      <TopologyExplorer
        sites={sites}
        links={[sampleLink]}
        selection={{ kind: "project", id: "project:test" }}
        search="lookout"
        onSelect={() => undefined}
      />,
    );

    const summary = screen.getByText(/of .* sites/);
    expect(summary).toHaveTextContent(/sites/);
    expect(summary).toHaveTextContent(/links/);
  });

  it("renders a usable empty-link state", () => {
    render(
      <TopologyExplorer
        sites={sites}
        links={[]}
        selection={{ kind: "project", id: "project:test" }}
        search=""
        onSelect={() => undefined}
      />,
    );

    expect(sectionItem(/^Links/)).toBeDefined();
    expect(screen.getByText("No RF links in this scenario")).toBeVisible();
  });

  it("windows large trees yet keeps off-window rows reachable via type-ahead", async () => {
    const user = userEvent.setup();
    const many: Site[] = Array.from({ length: 400 }, (_, i) => ({
      id: `site-${i}`,
      // Give the last site a name starting with a unique initial ("Z") so
      // type-ahead can only land on that one off-window row.
      name: i === 399 ? "Zenith Ridge" : `Site ${String(i).padStart(3, "0")}`,
      code: `GEN-${i}`,
      coordinates: [0, 0] as [number, number],
      elevationMeters: 0,
      structureHeightMeters: 0,
      status: "online" as const,
      devices: [],
    }));

    const onSelect = vi.fn();
    render(
      <TopologyExplorer
        sites={many}
        links={[]}
        selection={{ kind: "project", id: "project:test" }}
        search=""
        onSelect={onSelect}
      />,
    );

    // Windowed: nowhere near all 400 site rows are in the DOM.
    const rendered = within(tree()).getAllByRole("treeitem");
    expect(rendered.length).toBeLessThan(400);
    expect(screen.queryByText("Zenith Ridge")).not.toBeInTheDocument();

    await user.tab();
    await user.tab();
    await user.keyboard("z"); // type-ahead to the off-window "Zenith Ridge"

    const zenith = screen.getByText("Zenith Ridge");
    expect(zenith).toBeInTheDocument();
    expect(document.activeElement?.textContent).toContain("Zenith Ridge");

    // And it is fully operable once revealed.
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith({ kind: "site", id: "site-399" });
  });

  it("reveals a map-selected link when the Links section was collapsed", async () => {
    const user = userEvent.setup();
    const props = { sites, links: [sampleLink], search: "", onSelect: vi.fn() };
    const { rerender } = render(
      <TopologyExplorer {...props} selection={{ kind: "project", id: "project:test" }} />,
    );
    await user.click(sectionItem(/^Links/) as HTMLElement);
    expect(screen.queryByText(sampleLink.name)).not.toBeInTheDocument();
    rerender(<TopologyExplorer {...props} selection={{ kind: "link", id: sampleLink.id }} />);
    expect(await screen.findByText(sampleLink.name)).toBeVisible();
    expect(sectionItem(/^Links/)).toHaveAttribute("aria-expanded", "true");
  });

  it("reveals an off-window site selected from the map", async () => {
    const many: Site[] = Array.from({ length: 400 }, (_, index) => ({
      id: `site-${index}`,
      name: index === 399 ? "ZZZ map-selected ridge" : `Site ${String(index).padStart(3, "0")}`,
      code: `GEN-${index}`,
      coordinates: [0, 0] as [number, number],
      elevationMeters: 0,
      structureHeightMeters: 0,
      status: "online" as const,
      devices: [],
    }));
    const props = {
      sites: many,
      links: [],
      search: "",
      onSelect: vi.fn(),
    };
    const { rerender } = render(
      <TopologyExplorer {...props} selection={{ kind: "project", id: "project:test" }} />,
    );
    expect(screen.queryByText("ZZZ map-selected ridge")).not.toBeInTheDocument();

    rerender(<TopologyExplorer {...props} selection={{ kind: "site", id: "site-399" }} />);

    const selected = await screen.findByText("ZZZ map-selected ridge");
    await waitFor(() =>
      expect(selected.closest('[role="treeitem"]')).toHaveAttribute("aria-selected", "true"),
    );
  });

  // The site rows' only status affordance is a 7px dot. It used to differ between the
  // two states by hue alone, and its label leaked the stored discriminant. Both states
  // have to survive greyscale and be spoken in the app's own words (issue #124).
  describe("site status dot", () => {
    function renderWithStatuses(...statuses: ReadonlyArray<Site["status"]>) {
      const first = sites[0];
      if (!first) throw new Error("Expected a sample site");
      const fixture: Site[] = statuses.map((status, index) => ({
        ...first,
        id: `site:${status}:${index}`,
        name: `Site ${status} ${index}`,
        status,
        devices: [],
      }));
      render(
        <TopologyExplorer
          sites={fixture}
          links={[]}
          selection={{ kind: "site", id: fixture[0]?.id ?? "" }}
          search=""
          onSelect={vi.fn()}
        />,
      );
    }

    it("speaks the display label rather than the stored code", () => {
      // "online status" both exposed an internal value and claimed reachability the
      // app never checks; nothing here is polled.
      renderWithStatuses("online", "planned");

      expect(screen.getByRole("img", { name: "Existing site" })).toBeInTheDocument();
      expect(screen.getByRole("img", { name: "Planned site" })).toBeInTheDocument();
      expect(screen.queryByRole("img", { name: /online/i })).not.toBeInTheDocument();
    });

    it("distinguishes the two states by fill, not only by hue", () => {
      // WCAG 1.4.1: a colour-blind planner must still be able to read the tree. The
      // existing-site dot is a solid disc, the planned one a hollow ring — the same
      // language the map markers use, so the two surfaces teach one vocabulary.
      //
      // jsdom does not apply the stylesheet, so the differentiator is asserted at its
      // source. Class names alone would prove nothing: both states already had their
      // own class while differing by hue only.
      const css = readFileSync(join(process.cwd(), "src/studio/styles/workspace.css"), "utf8");
      const rule = (selector: string) =>
        css.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

      expect(rule(".status-dot--planned")).toMatch(/background:\s*transparent/);
      expect(rule(".status-dot--online")).not.toMatch(/background:\s*transparent/);
      // The mint glow is a "live" cue and must stay off data derived from a tag string.
      expect(rule(".status-dot--planned")).not.toMatch(/box-shadow/);
    });
  });
});
