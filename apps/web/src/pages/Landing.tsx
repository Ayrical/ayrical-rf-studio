import { Link } from "react-router";
import { PathProfile } from "../components/PathProfile";
import { SiteHeader } from "../components/SiteHeader";
import { CLI_BUILD_STEPS } from "../domain/agentConnection";
import { useInstanceMode } from "../instance/context";

const PILLARS = [
  {
    title: "Plan offline",
    body: "Save a project as a portable file on your device. Open the same file in the browser or with the rf-studio CLI, without an account.",
  },
  {
    title: "Connect an AI assistant",
    body: "Give an MCP client read-only access or let it edit a project. Review each change in the transaction history and undo it if needed.",
  },
  {
    title: "Host your own server",
    body: "Run one Docker container to share projects with your team. Choose who can view or edit them in the browser and through MCP.",
  },
] as const;

const CAPABILITIES = [
  [
    "Path analysis",
    "Terrain profiles from USGS and SRTM packages, obstruction and average-terrain diffraction, terrestrial clutter, and antenna-height sweeps across a whole design.",
  ],
  [
    "Link budgets",
    "ITU-R P.530 multipath outage and rain fade, ITU-R P.838 specific attenuation, ITU-R P.676 gaseous absorption, ITU-R P.2108 clutter loss — each result stored with the inputs and the model version that produced it.",
  ],
  [
    "Equipment",
    "Record your own radios and antennas or try the synthetic catalog. Its fictional part numbers demonstrate how to build a bill of materials.",
  ],
  [
    "Scenarios and revisions",
    "Fork a design into a variant, compare the variants record by record, name a revision, and restore a scenario from one. Lineage is recorded; nothing is inherited silently.",
  ],
  [
    "Interchange",
    "Preview LINKPlanner, KML, KMZ, CSV and GeoJSON imports before you apply them. Export projects to LINKPlanner and Google Earth.",
  ],
  [
    "The rest of the network",
    "Sites, devices, interfaces, IP prefixes, and addresses live in the same project as the RF design, so the topology and the paths never drift apart.",
  ],
] as const;

/**
 * Sign-in exists only on an Ayrical RF Studio server. Served statically (or opened from a download) the
 * same page offers the local, no-account Studio instead (#542). Until the origin answers,
 * neither is shown.
 */
export default function Landing() {
  const mode = useInstanceMode()?.kind;
  return (
    <>
      {mode === "server" ? (
        <SiteHeader />
      ) : (
        <SiteHeader>
          <nav>
            {mode === "local" ? (
              <Link className="button button--quiet" to="/app">
                Open Studio
              </Link>
            ) : null}
          </nav>
        </SiteHeader>
      )}
      <main>
        <section className="hero page">
          <p className="kicker">Point-to-point · Point-to-multipoint · Terrain-aware</p>
          <h1 className="hero__title">
            Plan the path.
            <em>Keep the record.</em>
          </h1>
          <p className="lede">
            Ayrical RF Studio helps you design fixed wireless networks. Check a radio path against
            terrain, calculate its link budget and compare antenna heights. Each result records the
            inputs and propagation model used.
          </p>
          {mode === "server" ? (
            <div className="hero__actions">
              <a className="button" href="/sign-in">
                Sign in
              </a>
              <span className="hero__note">Accounts come from an administrator's invitation.</span>
            </div>
          ) : mode === "local" ? (
            <div className="hero__actions">
              <Link className="button" to="/app">
                Open Studio
              </Link>
              <span className="hero__note">
                No account. Projects stay on this device until you save them as files.
              </span>
            </div>
          ) : (
            <div className="hero__actions" aria-busy="true" />
          )}
          <PathProfile />
        </section>

        <section className="pillars page">
          {PILLARS.map((pillar) => (
            <article className="pillar" key={pillar.title}>
              <h2>{pillar.title}</h2>
              <p>{pillar.body}</p>
            </article>
          ))}
        </section>

        <section className="spec page">
          <h2>What the tool does</h2>
          <dl className="spec__list">
            {CAPABILITIES.map(([term, description]) => (
              <div style={{ display: "contents" }} key={term}>
                <dt>{term}</dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="spec page">
          <h2>Build the CLI</h2>
          <p>
            Clone the <a href="https://github.com/Ayrical/ayrical-rf-studio">source repository</a>,
            install the prerequisites in the README and run these commands from the repository root.
          </p>
          <dl className="spec__list">
            {CLI_BUILD_STEPS.map(([term, command]) => (
              <div style={{ display: "contents" }} key={term}>
                <dt>{term}</dt>
                <dd>
                  <code>{command}</code>
                </dd>
              </div>
            ))}
          </dl>
        </section>

        {mode === "server" ? (
          <section className="closing page">
            <h2>Already have an account?</h2>
            <p className="lede">
              Sign in to open the projects your team has saved, switch between design scenarios, and
              review a network without installing anything.
            </p>
            <a className="button" href="/sign-in">
              Sign in to Ayrical RF Studio
            </a>
          </section>
        ) : mode === "local" ? (
          <section className="closing page">
            <h2>Start a plan in this browser</h2>
            <p className="lede">
              Create a project or open an <code>.rfstudio</code> file from the CLI. Planning,
              terrain and RF calculations run here; your project is saved to files you choose.
            </p>
            <Link className="button" to="/app">
              Open Ayrical RF Studio
            </Link>
          </section>
        ) : null}
      </main>
      <footer className="site-footer page">
        <p>
          Ayrical RF Studio uses the Apache License 2.0. Third-party components retain their
          respective licenses.
        </p>
        <p>Ayrical and Ayrical RF Studio are trademarks of Ayrical.</p>
      </footer>
    </>
  );
}
