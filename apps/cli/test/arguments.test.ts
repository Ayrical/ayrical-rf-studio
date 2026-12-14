import { describe, expect, it } from "vitest";
import { parseArguments } from "../src/arguments.js";

describe("CLI argument parsing", () => {
  it("accepts globals before and after commands and preserves spaced Unicode paths", () => {
    expect(
      parseArguments([
        "site",
        "get",
        "north",
        "--project",
        "/tmp/Ayrical RF Studio Projects/Montréal Ω.rfstudio",
        "--json",
      ]),
    ).toMatchObject({
      positionals: ["site", "get", "north"],
      options: {
        project: "/tmp/Ayrical RF Studio Projects/Montréal Ω.rfstudio",
        json: true,
        actorType: "human",
      },
    });
  });

  it("supports equals syntax and rejects conflicting stream modes", () => {
    expect(parseArguments(["project", "info", "--project=demo.rfstudio"]).options.project).toBe(
      "demo.rfstudio",
    );
    expect(() => parseArguments(["project", "info", "--input=-", "--input-json={}"])).toThrow(
      "mutually exclusive",
    );
    expect(() => parseArguments(["project", "info", "--quiet", "--verbose"])).toThrow(
      "mutually exclusive",
    );
    expect(() => parseArguments(["project", "info", "--force"])).toThrow("Unknown option");
    expect(parseArguments(["history", "diff", "--from", "1", "--to", "2"]).options).toMatchObject({
      fromRevision: 1,
      toRevision: 2,
    });
  });
});
