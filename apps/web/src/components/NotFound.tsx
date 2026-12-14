import { Link } from "react-router";

export function NotFound() {
  return (
    <main className="projects">
      <p className="kicker">404</p>
      <h1>That page does not exist.</h1>
      <p className="lede">
        <Link to="/">Back to the start</Link>
      </p>
    </main>
  );
}
