import { describe, expect, it } from "vitest";
import {
  addressRoleLabel,
  deviceRoleLabel,
  lifecycleStateLabel,
  linkKindLabel,
  nodeStatusLabel,
  polarizationLabel,
  scenarioStateLabel,
} from "./enumLabels";

describe("enum labels", () => {
  it("turns storage codes into human copy, never showing the raw enum", () => {
    // The review found raw codes ("ptp", "in-review") rendered verbatim as labels.
    expect(linkKindLabel("ptp")).toBe("Point-to-point");
    expect(linkKindLabel("licensed-microwave")).toBe("Licensed microwave");
    expect(scenarioStateLabel("in-review")).toBe("In review");
    expect(lifecycleStateLabel("live")).toBe("Live");
    expect(deviceRoleLabel("firewall")).toBe("Firewall");
    expect(addressRoleLabel("management")).toBe("Management");
    expect(polarizationLabel("dual")).toBe("Dual");
    expect(nodeStatusLabel("planned")).toBe("Planned");
  });

  it("does not translate the stored 'online' code into a claim of live reachability", () => {
    // #124: the app never contacts a device. projectView.ts sets this from whether the
    // site's tags contain "planned", so "Online" asserted something no check supports.
    // "Existing" is the planning term the value actually carries.
    expect(nodeStatusLabel("online")).toBe("Existing");
    expect(nodeStatusLabel("online")).not.toBe("Online");
  });

  it("degrades an unknown code to a humanized label instead of throwing", () => {
    // A label must never crash a read surface, even on data from a newer schema.
    expect(linkKindLabel("point_to_point_v2")).toBe("Point To Point V2");
    expect(scenarioStateLabel("")).toBe("");
  });
});
