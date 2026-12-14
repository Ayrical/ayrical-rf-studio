import { describe, expect, it, vi } from "vitest";
import { openBrowserDetached } from "../src/runner.js";

const child = () => {
  const noop = () => undefined;
  return { once: noop, unref: noop } as unknown as ReturnType<
    typeof import("node:child_process").spawn
  >;
};

describe("openBrowserDetached", () => {
  it("never hands a URL with cmd.exe metacharacters to the Windows opener", () => {
    // cmd.exe expands & | ^ % ! inside arguments even with array spawn, so a
    // hostile server's verification URL would become command execution.
    const spawn = vi.fn().mockReturnValue(child());
    openBrowserDetached("https://evil.example/a?b=1&calc.exe", spawn as never, "win32");
    openBrowserDetached("https://evil.example/%PATH%", spawn as never, "win32");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("opens a plain verification URL through the platform opener", () => {
    const spawn = vi.fn().mockReturnValue(child());
    openBrowserDetached("https://verify.example/device?user_code=ABCD", spawn as never, "win32");
    expect(spawn).toHaveBeenCalledWith(
      "cmd",
      ["/c", "start", "", "https://verify.example/device?user_code=ABCD"],
      { detached: true, stdio: "ignore" },
    );
    const posixSpawn = vi.fn().mockReturnValue(child());
    openBrowserDetached(
      "https://verify.example/device?user_code=AB&CD",
      posixSpawn as never,
      "linux",
    );
    // POSIX spawn takes array arguments with no shell, so metacharacters are inert.
    expect(posixSpawn).toHaveBeenCalledWith(
      "xdg-open",
      ["https://verify.example/device?user_code=AB&CD"],
      { detached: true, stdio: "ignore" },
    );
  });
});
