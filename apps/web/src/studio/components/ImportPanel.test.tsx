import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LPP_PARSER_VERSION } from "@ayrical-rf/import-core";
import { currentState } from "@ayrical-rf/project-core";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { importSessionKey, loadImportSession } from "../domain/importSession";
import { asAsync } from "../test/asyncCallbacks";
import { createDemoLedger } from "../test/demoProject";
import { ImportPanel } from "./ImportPanel";

const projectState = currentState(createDemoLedger());

function testFile(contents: string | Uint8Array, name: string, type: string): File {
  const bytes = typeof contents === "string" ? new TextEncoder().encode(contents) : contents;
  const arrayBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const file = new File([arrayBuffer], name, { type });
  Object.defineProperty(file, "arrayBuffer", {
    configurable: true,
    value: async () => arrayBuffer,
  });
  return file;
}

describe("ImportPanel", () => {
  it("detects a renamed LPP by bzip2 and SQLite magic, previews links, and applies sites", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported 2 sites." });
    const onClose = vi.fn();
    const bytes = readFileSync(
      join(process.cwd(), "../../packages/import-core/test/fixtures/lpp/subscriber-places.lpp"),
    );
    render(
      <ImportPanel
        open
        revision={4}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={onClose}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(bytes, "renamed.bin", "application/octet-stream"),
    );
    expect(await screen.findByText(LPP_PARSER_VERSION)).toBeVisible();
    expect(screen.getByText("See what the LINKPlanner links contain")).toBeVisible();
    expect(screen.getByText("SOURCE_CONTENT_NOT_IMPORTED")).toBeVisible();
    expect(screen.getByText("LPP_LINKS_REQUIRE_RF_MAPPING")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Also import the 3 subscriber locations as sites",
      }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Apply sites" }));
    await waitFor(() => expect(onApply).toHaveBeenCalledOnce());
    expect(onApply.mock.calls[0]?.[0]).toMatchObject({
      format: "lpp",
      statistics: { acceptedRecords: 2 },
    });
    expect(screen.getByRole("button", { name: "Done" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Also import the \d+ links/u })).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Also import the 3 subscriber locations as sites",
      }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("previews subscriber places from the diagnostic action and applies them as sites", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported subscribers." });
    const bytes = readFileSync(
      join(
        process.cwd(),
        "../../packages/import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp",
      ),
    );
    render(
      <ImportPanel
        open
        revision={8}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(bytes, "subscribers.lpp", "application/octet-stream"),
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Also import the 2 subscriber locations as sites",
      }),
    );

    expect(screen.getByRole("cell", { name: "SUBSCRIBER-ALPHA" })).toBeVisible();
    expect(screen.getByLabelText("Reason (saved to History)")).toHaveValue(
      "Migrate subscribers.lpp — subscriber places",
    );
    await user.click(screen.getByRole("button", { name: "Apply sites" }));

    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        mapping: { kind: "site", name: "subscriber_places.attrs.name" },
        statistics: expect.objectContaining({ acceptedRecords: 2 }),
      }),
      "Migrate subscribers.lpp — subscriber places",
      8,
      { kind: "site" },
      "baseline",
    );
  });

  it("cancels without applying the selected file", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onApply = vi.fn();
    render(
      <ImportPanel
        open
        revision={4}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={onClose}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile("id,name,lat,lon\na,Alpha,40,-105\n", "sites.csv", "text/csv"),
    );
    await screen.findByText("csv-rfc4180@1.0.0");
    await user.click(screen.getByRole("button", { name: "Cancel import and discard this draft" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("reports fatal UTF-8 diagnostics and never enables apply", async () => {
    const user = userEvent.setup();
    render(
      <ImportPanel
        open
        revision={1}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(vi.fn())}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(new Uint8Array([0xff, 0xfe]), "broken.csv", "text/csv"),
    );
    expect(await screen.findByText("INVALID_UTF8")).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply sites" })).toBeDisabled();
  });

  it("requires explicit field mapping and previews without invoking apply", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(
      <ImportPanel
        open
        revision={7}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(
        "key,site_label,northing,easting,street\na,Alpha,40,-105,1 Main\n",
        "custom.csv",
        "text/csv",
      ),
    );
    await user.selectOptions(screen.getByLabelText(/Site name/u), "site_label");
    await user.selectOptions(screen.getByLabelText("External ID"), "key");
    await user.selectOptions(screen.getByLabelText("Latitude"), "northing");
    await user.selectOptions(screen.getByLabelText("Longitude"), "easting");
    await user.selectOptions(screen.getByLabelText("Address"), "street");
    await user.click(screen.getByRole("button", { name: "Preview mapped records" }));
    expect(
      await screen.findByText("Ready — everything imports together, or nothing does"),
    ).toBeVisible();
    expect(screen.getByRole("cell", { name: "Alpha" })).toBeVisible();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("applies a clean preview with its captured revision and shows status", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({
      ok: true,
      message: "Imported 1 site. Use Undo to reverse the entire import.",
      transactionId: "transaction:import",
    });
    render(
      <ImportPanel
        open
        revision={9}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile("id,name,lat,lon\na,Alpha,40,-105\n", "sites.csv", "text/csv"),
    );
    await user.click(screen.getByRole("button", { name: "Preview mapped records" }));
    // CSV walks all three steps, so the badges a planner reads are 1, 2, 3.
    expect([...document.querySelectorAll(".import-step")].map((step) => step.textContent)).toEqual([
      "1",
      "2",
      "3",
    ]);
    await user.click(screen.getByRole("button", { name: "Apply sites" }));
    expect(onApply).toHaveBeenCalledOnce();
    expect(onApply.mock.calls[0]?.[2]).toBe(9);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Imported 1 site"));
  });

  it("safely previews KML sites while retaining line evidence for explicit RF mapping", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported 2 sites." });
    render(
      <ImportPanel
        open
        revision={12}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(
        `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
          <Placemark><name>Alpha</name><Point><coordinates>-105,40,1800</coordinates></Point></Placemark>
          <Placemark><name>Bravo</name><Point><coordinates>-104,41</coordinates></Point></Placemark>
          <Placemark><name>Path</name><LineString><coordinates>-105,40 -104,41</coordinates></LineString></Placemark>
        </Document></kml>`,
        "radio-mobile.kml",
        "application/vnd.google-earth.kml+xml",
      ),
    );
    expect(await screen.findByText("kml-2.2-migration@1.4.0")).toBeVisible();
    expect(screen.getByText(/vendor's own RF settings/u)).toBeVisible();
    expect(screen.getByText("KML_LINKS_REQUIRE_RF_MAPPING")).toBeVisible();
    expect(screen.getByRole("cell", { name: "Alpha" })).toBeVisible();
    // KML skips field mapping entirely, so the visible numbering closes up to 1, 2. A planner
    // who reads "step 1" then "step 3" goes looking for a step that does not exist.
    expect([...document.querySelectorAll(".import-step")].map((step) => step.textContent)).toEqual([
      "1",
      "2",
    ]);
    expect(screen.getByRole("button", { name: "Apply sites" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Apply sites" }));
    expect(onApply.mock.calls[0]?.[0]).toMatchObject({
      format: "kml",
      statistics: { acceptedRecords: 2 },
    });
    expect(screen.getByRole("button", { name: "Also import the 1 link" })).toBeVisible();
  });

  it("runs the LPP link second pass with the MCP mapping and explicit ptp application", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported." });
    const source = readFileSync(
      join(
        process.cwd(),
        "../../packages/import-core/test/fixtures/lpp/linkplanner-6.4.2-synthetic.lpp",
      ),
    );
    const rendered = render(
      <ImportPanel
        open
        revision={12}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(source, "second-pass.lpp", "application/octet-stream"),
    );
    await user.click(await screen.findByRole("button", { name: "Apply sites" }));
    const sitesPreview = onApply.mock.calls[0]?.[0];
    if (!sitesPreview) throw new Error("Expected the site preview");
    const provenance = projectState.sites[0]?.provenance;
    if (!provenance) throw new Error("Expected demo provenance");
    const importedSites = sitesPreview.records.map(
      (record: (typeof sitesPreview.records)[number]) => {
        if (record.kind !== "site") throw new Error("Expected a site record");
        if (record.latitudeDegrees === undefined || record.longitudeDegrees === undefined)
          throw new Error("Expected LPP site coordinates");
        return {
          id: record.externalKey,
          scenarioId: "baseline",
          name: record.name,
          location: {
            latitude: record.latitudeDegrees,
            longitude: record.longitudeDegrees,
          },
          tags: ["planned"],
          provenance,
        };
      },
    );
    rendered.rerender(
      <ImportPanel
        open
        revision={13}
        projectState={{ ...projectState, sites: [...projectState.sites, ...importedSites] }}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Also import the 7 links" }));
    expect(await screen.findByRole("heading", { name: "Link resolution" })).toBeVisible();
    expect(screen.getAllByText(/Unresolved RF inputs:.*frequencyMHz/u)).not.toHaveLength(0);
    expect(screen.getByLabelText("Reason (saved to History)")).toHaveValue(
      "Migrate second-pass.lpp — links",
    );
    await user.click(screen.getByRole("button", { name: "Apply links" }));

    expect(onApply).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        mapping: { kind: "link", name: "links.attrs.name" },
      }),
      "Migrate second-pass.lpp — links",
      13,
      { kind: "link", linkKind: "ptp" },
      "baseline",
    );
  });

  it("keeps the latest file selection when an earlier file finishes reading last", async () => {
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported latest site." });
    let resolveEarlier: ((value: ArrayBuffer) => void) | undefined;
    let resolveLatest: ((value: ArrayBuffer) => void) | undefined;
    const earlierBytes = new TextEncoder().encode(
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>Earlier site</name><Point><coordinates>-105,40</coordinates></Point></Placemark></kml>',
    );
    const latestBytes = new TextEncoder().encode(
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>Latest site</name><Point><coordinates>-104,41</coordinates></Point></Placemark></kml>',
    );
    const earlier = new File([earlierBytes], "earlier.kml", {
      type: "application/vnd.google-earth.kml+xml",
    });
    const latest = new File([latestBytes], "latest.kml", {
      type: "application/vnd.google-earth.kml+xml",
    });
    Object.defineProperty(earlier, "arrayBuffer", {
      configurable: true,
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveEarlier = resolve;
        }),
    });
    Object.defineProperty(latest, "arrayBuffer", {
      configurable: true,
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveLatest = resolve;
        }),
    });
    render(
      <ImportPanel
        open
        revision={12}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    const input = screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u);
    fireEvent.change(input, { target: { files: [earlier] } });
    fireEvent.change(input, { target: { files: [latest] } });

    await act(async () => {
      resolveLatest?.(
        latestBytes.buffer.slice(
          latestBytes.byteOffset,
          latestBytes.byteOffset + latestBytes.byteLength,
        ),
      );
    });
    expect(await screen.findByRole("cell", { name: "Latest site" })).toBeVisible();

    await act(async () => {
      resolveEarlier?.(
        earlierBytes.buffer.slice(
          earlierBytes.byteOffset,
          earlierBytes.byteOffset + earlierBytes.byteLength,
        ),
      );
    });
    expect(screen.getByText("latest.kml")).toBeVisible();
    expect(screen.getByRole("cell", { name: "Latest site" })).toBeVisible();
    expect(screen.queryByRole("cell", { name: "Earlier site" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Apply sites" }));
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        source: expect.objectContaining({ fileName: "latest.kml" }),
      }),
      "Migrate latest.kml",
      12,
      expect.anything(),
      "baseline",
    );
  });

  it("reverifies KML evidence after Escape/reopen and blocks Apply if retained bytes change", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported 2 sites." });
    const props = {
      open: true,
      revision: 13,
      projectState,
      activeScenarioId: "baseline",
      onClose: vi.fn(),
      onApply,
    } as const;
    const source = `<kml xmlns="http://www.opengis.net/kml/2.2"><Document id="resume">
      <Placemark id="alpha"><name>Alpha</name><Point><coordinates>-105,40</coordinates></Point></Placemark>
      <Placemark id="bravo"><name>Bravo</name><Point><coordinates>-104,41</coordinates></Point></Placemark>
      <Placemark id="path"><name>Path</name><LineString><coordinates>-105,40 -104,41</coordinates></LineString></Placemark>
    </Document></kml>`;
    const first = render(<ImportPanel {...props} />);
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(source, "resume-radio-mobile.kml", "application/vnd.google-earth.kml+xml"),
    );
    expect(await screen.findByText(/kml-2\.2-migration@1\.\d+\.0/u)).toBeVisible();
    expect(screen.getByText(/keeps what the file actually carries/iu)).toBeVisible();
    expect(screen.getByText("KML_LINKS_REQUIRE_RF_MAPPING")).toBeVisible();

    await user.keyboard("{Escape}");
    first.unmount();
    render(<ImportPanel {...props} />);

    expect(screen.getByText(/still matches what was read before/iu)).toBeVisible();
    expect(screen.getByText(/keeps what the file actually carries/iu)).toBeVisible();
    expect(screen.getByText(/kml-2\.2-migration@1\.\d+\.0/u)).toBeVisible();
    expect(screen.getByText("KML_LINKS_REQUIRE_RF_MAPPING")).toBeVisible();
    expect(screen.getByText(/Path:/u)).toBeInTheDocument();
    const apply = screen.getByRole("button", { name: "Apply sites" });
    expect(apply).toBeEnabled();

    const saved = loadImportSession(
      importSessionKey(projectState.project.id, props.activeScenarioId),
    );
    if (!saved?.source) throw new Error("Expected the retained KML source");
    saved.source.bytes[0] = "=".charCodeAt(0);
    await user.click(apply);

    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByText(/no longer matches what was checked earlier/iu)).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply sites" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
  });

  it("invalidates a preview when the active scenario changes", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const rendered = render(
      <ImportPanel
        open
        revision={9}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile("id,name,lat,lon\na,Alpha,40,-105\n", "sites.csv", "text/csv"),
    );
    await user.click(screen.getByRole("button", { name: "Preview mapped records" }));
    expect(
      await screen.findByText("Ready — everything imports together, or nothing does"),
    ).toBeVisible();

    rendered.rerender(
      <ImportPanel
        open
        revision={9}
        projectState={projectState}
        activeScenarioId="scenario:other"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );

    expect(
      await screen.findByText(
        "The active scenario changed. Preview the file again before applying it.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply sites" })).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("maps a device parent and role before one atomic apply", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported device." });
    render(
      <ImportPanel
        open
        revision={2}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile("id,name,site\nd1,Router,s1\n", "devices.csv", "text/csv"),
    );
    await user.selectOptions(screen.getByLabelText("Record type"), "device");
    await user.selectOptions(screen.getByLabelText(/Device name/u), "name");
    await user.selectOptions(screen.getByLabelText("External ID"), "id");
    await user.selectOptions(screen.getByLabelText("Site external ID"), "site");
    await user.click(screen.getByRole("button", { name: "Preview mapped records" }));
    const parent = await screen.findByLabelText("Site for source value s1");
    const firstSite = projectState.sites[0];
    if (!firstSite) throw new Error("Expected demo site");
    expect(screen.getByRole("button", { name: "Apply devices" })).toBeDisabled();
    await user.selectOptions(parent, firstSite.id);
    await user.selectOptions(screen.getByLabelText("Imported device role"), "router");
    await user.click(screen.getByRole("button", { name: "Apply devices" }));
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ mapping: expect.objectContaining({ kind: "device" }) }),
      "Import devices.csv",
      2,
      expect.objectContaining({
        kind: "device",
        role: "router",
        parentIds: expect.objectContaining({}),
      }),
      "baseline",
    );
    const application = onApply.mock.calls[0]?.[3];
    expect(Object.values(application?.parentIds ?? {})).toContain(firstSite.id);
  });

  it("maps IP relationships and an explicit missing-interface policy before apply", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported address." });
    render(
      <ImportPanel
        open
        revision={3}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile(
        "id,address,prefix,device,interface\na1,192.0.2.14,29,d1,uplink0\n",
        "addresses.csv",
        "text/csv",
      ),
    );
    await user.selectOptions(screen.getByLabelText("Record type"), "ip");
    await user.selectOptions(screen.getByLabelText(/IP address/u), "address");
    await user.selectOptions(screen.getByLabelText("External ID"), "id");
    await user.selectOptions(screen.getByLabelText("Prefix length"), "prefix");
    await user.selectOptions(screen.getByLabelText("Device external ID"), "device");
    await user.selectOptions(screen.getByLabelText("Interface name"), "interface");
    await user.click(screen.getByRole("button", { name: "Preview mapped records" }));
    const parent = await screen.findByLabelText("Device for source value d1");
    const firstDevice = projectState.devices[0];
    if (!firstDevice) throw new Error("Expected demo device");
    expect(screen.getByRole("button", { name: "Apply IP addresses" })).toBeDisabled();
    await user.selectOptions(parent, firstDevice.id);
    await user.selectOptions(screen.getByLabelText("Imported address role"), "management");
    await user.selectOptions(screen.getByLabelText("If a named interface is missing"), "ethernet");
    await user.click(screen.getByRole("button", { name: "Apply IP addresses" }));
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ mapping: expect.objectContaining({ kind: "ip" }) }),
      "Import addresses.csv",
      3,
      expect.objectContaining({
        kind: "ip",
        role: "management",
        createMissingInterfaceAs: "ethernet",
        parentIds: expect.objectContaining({}),
      }),
      "baseline",
    );
    const application = onApply.mock.calls[0]?.[3];
    expect(Object.values(application?.parentIds ?? {})).toContain(firstDevice.id);
  });

  it("blocks on a rejected row, then applies the rest as one audited transaction once excluded", async () => {
    // A single malformed row must not force the whole survey to be rejected. Excluding it is a
    // conscious, audited choice: the good row applies atomically and the excluded line is recorded.
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported 1 site." });
    render(
      <ImportPanel
        open
        revision={5}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile("id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\n", "survey.csv", "text/csv"),
    );
    await user.click(screen.getByRole("button", { name: "Preview mapped records" }));

    // The blocker is explicit and the disabled button now says why.
    expect(await screen.findByRole("button", { name: /1 rejected row/ })).toBeVisible();
    expect(screen.getByText("Fix 1 problem to apply")).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply sites" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Exclude all failing rows" }));

    const applyButton = screen.getByRole("button", { name: "Apply 1 of 2 rows" });
    expect(applyButton).toBeEnabled();
    await user.click(applyButton);

    expect(onApply).toHaveBeenCalledOnce();
    // The application contract carries the stable row identity; the shared audited application
    // boundary derives the clean preview and transaction reason from the original preview.
    expect(onApply.mock.calls[0]?.[0].statistics.rejectedRecords).toBe(1);
    expect(onApply.mock.calls[0]?.[1]).toBe("Import survey.csv");
    expect(onApply.mock.calls[0]?.[3]).toMatchObject({
      kind: "site",
      exclusions: [{ recordIndex: 1 }],
    });
  });

  it("keeps Apply disabled until a possible-duplicate row is consciously excluded", async () => {
    // Soft duplicates are kept by the normalizer but still block the clean gate; a per-row exclude
    // resolves exactly that row and shrinks the applied count.
    const user = userEvent.setup();
    const onApply = vi.fn().mockReturnValue({ ok: true, message: "Imported 1 site." });
    render(
      <ImportPanel
        open
        revision={6}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(onApply)}
      />,
    );
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile("id,name,lat,lon\na,Alpha,40,-105\nb,Alpha,40,-105\n", "dupes.csv", "text/csv"),
    );
    await user.click(screen.getByRole("button", { name: "Preview mapped records" }));

    expect(await screen.findByRole("button", { name: /1 duplicate row/ })).toBeVisible();
    await user.click(screen.getByRole("checkbox"));

    const applyButton = screen.getByRole("button", { name: "Apply 1 of 2 rows" });
    expect(applyButton).toBeEnabled();
    await user.click(applyButton);
    expect(onApply.mock.calls[0]?.[0].records).toHaveLength(2);
    expect(onApply.mock.calls[0]?.[3]).toMatchObject({
      exclusions: [{ recordIndex: 1 }],
    });
  });

  it("resumes a closed import wizard instead of destroying the mapping", async () => {
    // Escape used to unmount the wizard and discard a multi-step CSV mapping. It now
    // preserves the draft for the session, so reopening resumes exactly where it was.
    const user = userEvent.setup();
    const props = {
      open: true,
      revision: 4,
      projectState,
      activeScenarioId: "baseline",
      onClose: vi.fn(),
      onApply: vi.fn(),
    } as const;
    const first = render(<ImportPanel {...props} />);
    await user.upload(
      screen.getByLabelText(/Choose a CSV, GeoJSON, KML, KMZ, or LPP file/u),
      testFile("id,name,lat,lon\na,Alpha,40,-105\n", "resume-sites.csv", "text/csv"),
    );
    await screen.findByText("csv-rfc4180@1.0.0");

    await user.keyboard("{Escape}");
    expect(props.onClose).toHaveBeenCalledOnce();
    first.unmount();

    render(<ImportPanel {...props} />);
    expect(screen.getByText(/Resumed import of/)).toBeVisible();
    // The inspected file state (step 2) survived the close, not just the file name.
    expect(screen.getByText("csv-rfc4180@1.0.0")).toBeVisible();

    // Clear the module-scoped session so it does not leak into other tests.
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
  });

  it("restores the invoking control after Escape closes the modal", async () => {
    const user = userEvent.setup();
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const view = render(
      <ImportPanel
        open
        revision={4}
        projectState={projectState}
        activeScenarioId="baseline"
        onClose={vi.fn()}
        onApply={asAsync(vi.fn())}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Cancel import and discard this draft" }),
    ).toHaveFocus();
    await user.keyboard("{Escape}");
    view.unmount();

    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
