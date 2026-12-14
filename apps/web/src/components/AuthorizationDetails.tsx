import type { AuthorizationContext } from "../api/browserAuth";

/** All client metadata is untrusted text. Never render remote logos or HTML supplied by a client. */
export function AuthorizationDetails({ context }: { context: AuthorizationContext }) {
  return (
    <section aria-label="Requested access" className="authorization-details">
      <h2>{context.clientName}</h2>
      <p>
        Client names are supplied by the requesting application. Check the identifier and
        destination before approving.
      </p>
      <dl>
        <dt>Client ID</dt>
        <dd>{context.clientId}</dd>
        {context.redirectUri && (
          <>
            <dt>Redirect origin</dt>
            <dd>
              {context.redirectOrigin === "null" ? "Native application" : context.redirectOrigin}
            </dd>
            <dt>Redirect URI</dt>
            <dd>{context.redirectUri}</dd>
          </>
        )}
        {context.userCode && (
          <>
            <dt>Device code</dt>
            <dd>{context.userCode}</dd>
          </>
        )}
        <dt>Permissions</dt>
        <dd>
          {context.scopes.length ? (
            <ul>
              {context.scopes.map((scope) => (
                <li key={scope}>{scope}</li>
              ))}
            </ul>
          ) : (
            "No additional scopes requested"
          )}
        </dd>
        <dt>Resources</dt>
        <dd>
          {context.resources.length ? (
            <ul>
              {context.resources.map((resource) => (
                <li key={resource}>{resource}</li>
              ))}
            </ul>
          ) : (
            "No resource specified"
          )}
        </dd>
      </dl>
    </section>
  );
}
