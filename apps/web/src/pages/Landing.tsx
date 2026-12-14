import { ArrowUpRight, Github, Terminal } from "lucide-react";
import { Link } from "react-router";
import { PathProfile } from "../components/PathProfile";
import { SiteHeader } from "../components/SiteHeader";
import { CLI_BUILD_STEPS } from "../domain/agentConnection";
import { useInstanceMode } from "../instance/context";

export default function Landing() {
  const mode = useInstanceMode()?.kind;
  return (
    <div className="field-guide">
      <SiteHeader>
        <nav>
          <a className="guide-nav" href="#cli">
            CLI
          </a>
          <a className="guide-nav" href="#agents">
            AI agents
          </a>
          <a href="https://github.com/Ayrical/ayrical-rf-studio" aria-label="GitHub">
            <Github aria-hidden="true" size={18} />
            <span>GitHub</span>
          </a>
          {mode === "server" ? (
            <a className="button button--quiet" href="/sign-in">
              Sign in
            </a>
          ) : mode === "local" ? (
            <Link className="button button--quiet" to="/app">
              Open Studio
            </Link>
          ) : null}
        </nav>
      </SiteHeader>
      <main>
        <section className="hero">
          <div className="page">
            <p className="kicker">Open source · Fixed wireless</p>
            <h1 className="hero__title">
              RF link planning <em>for remote terrain.</em>
            </h1>
            <p className="lede">
              Trace a radio path across ridgelines, check Fresnel clearance and calculate a link
              budget. Work from the command line, on a map or with an AI agent.
            </p>
            <div className="hero__actions">
              <a className="button" href="#cli">
                <Terminal aria-hidden="true" size={19} />
                Get the CLI
              </a>
              {mode === "local" ? (
                <Link className="button button--quiet" to="/app">
                  Open Studio
                </Link>
              ) : (
                <a className="button button--quiet" href="#agents">
                  Connect an agent
                </a>
              )}
            </div>
          </div>
        </section>
        <section className="chapter page" id="cli">
          <div>
            <p className="kicker">01 / Command line</p>
            <h2>Start on your machine</h2>
            <p>
              Clone the <a href="https://github.com/Ayrical/ayrical-rf-studio">source repository</a>
              . From its root, build the CLI with Node.js 22.17.1 or later in 22.x, pnpm 10.28.2,
              Rust 1.97.0 and a C++ compiler.
            </p>
            <a
              className="field-link"
              href="https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/first-link.md"
            >
              Run a 5.8 GHz example <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
          <div className="field-terminal">
            <div className="kicker">
              <Terminal size={16} aria-hidden="true" /> Shell
            </div>
            <pre>
              <code>{CLI_BUILD_STEPS.map(([, command]) => command).join("\n")}</code>
            </pre>
          </div>
        </section>
        <section className="chapter page" id="paths">
          <div>
            <p className="kicker">02 / Terrain</p>
            <h2>Will the path clear?</h2>
            <p>
              Import LINKPlanner, KML, KMZ, CSV or GeoJSON files. Compare antenna heights against an
              elevation profile and estimate point-to-point path loss with NTIA ITM (Longley–Rice).
              For a shared CLI map, build with <code>pnpm workspace:build</code> and open your file
              with <code>rf-studio serve</code>. The area coverage preview uses free-space loss
              only.
            </p>
            <a
              className="field-link"
              href="https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/user-guide.md"
            >
              Explore the web planner <ArrowUpRight size={16} aria-hidden="true" />
            </a>
            <a
              className="field-link"
              href="https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/splat.md"
            >
              Run a local SPLAT! path study <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
          <PathProfile />
        </section>
        <section className="chapter page" id="agents">
          <div>
            <p className="kicker">03 / Model Context Protocol</p>
            <h2>Bring an agent along</h2>
            <p>
              Point an MCP client at a saved <code>.rfstudio</code> project. Start with read-only
              access to the plan. Ask which sites are missing antenna heights or what assumptions
              went into a link budget.
            </p>
            <a
              className="field-link"
              href="https://github.com/Ayrical/ayrical-rf-studio/blob/main/docs/agent-guide.md"
            >
              Read the agent guide <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
          <div className="field-terminal">
            <div className="kicker">
              <Terminal size={16} aria-hidden="true" /> Local MCP server · stdio
            </div>
            <pre>
              <code>
                {[
                  "node apps/cli/dist/cli.js mcp",
                  "  --project /absolute/path/plan.rfstudio",
                  "  --actor-id reviewer --read-only",
                  "  --features projects,topology,rf",
                ].join(" \\\n")}
              </code>
            </pre>
          </div>
        </section>
      </main>
      <footer className="site-footer page">
        <p>Ayrical RF Studio · Apache 2.0 · Third-party components retain their own licenses.</p>
        <p>Ayrical and Ayrical RF Studio are trademarks of Ayrical.</p>
      </footer>
    </div>
  );
}
