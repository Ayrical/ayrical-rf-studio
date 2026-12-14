/**
 * Structural checks for live-region nesting, shared by the panels that announce
 * long-running work.
 *
 * An assertive announcement only interrupts if the assistive technology sees it as a
 * region of its own. WebKit exposes a `role=alert` that sits inside an `aria-live=polite`
 * ancestor as part of that polite subtree, so the failure is queued behind whatever
 * progress chatter is already pending and the user hears it late or not at all. Asserting
 * that a `role=alert` node exists does not catch this — only the ancestor relationship
 * does.
 */

const ASSERTIVE_SELECTOR = '[role="alert"],[aria-live="assertive"]';
const POLITE_SELECTOR = '[aria-live="polite"],[role="status"],[role="log"]';

/**
 * Names every assertive announcement in `root` that has a polite live-region ancestor.
 * Returns an empty array when the tree is sound, so a test reads
 * `expect(assertiveRegionsUnderPoliteAncestors(document.body)).toEqual([])` and fails with
 * the offending pair spelled out.
 */
export function assertiveRegionsUnderPoliteAncestors(root: ParentNode): string[] {
  return [...root.querySelectorAll<HTMLElement>(ASSERTIVE_SELECTOR)].flatMap((assertive) => {
    // parentElement, not the node itself: an assertive region is allowed to be its own
    // nearest match, we only care about ancestors that outrank it.
    const polite = assertive.parentElement?.closest<HTMLElement>(POLITE_SELECTOR);
    return polite ? [`${describe(assertive)} is nested inside polite ${describe(polite)}`] : [];
  });
}

function describe(node: HTMLElement): string {
  const attributes = ["role", "aria-live", "data-testid", "class"]
    .map((name) => (node.getAttribute(name) ? ` ${name}="${node.getAttribute(name)}"` : ""))
    .join("");
  return `<${node.tagName.toLowerCase()}${attributes}>`;
}
