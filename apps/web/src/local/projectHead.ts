import { canonicalEqual, type ProjectLedger } from "@ayrical-rf/project-core";

/**
 * A compact identity for a ledger's head: its revision and the checksum that chains every
 * transaction back to genesis (the genesis snapshot checksum for an empty history). Two ledgers
 * that both passed project-core validation and share a head share their whole history.
 */
export function ledgerHead(ledger: ProjectLedger): string {
  const last = ledger.transactions.at(-1);
  const genesis = ledger.snapshots.find(({ revision }) => revision === 0);
  if (!genesis) throw new Error("Project ledger has no genesis snapshot");
  return `r${ledger.transactions.length}:${last ? last.chainChecksum : genesis.checksum}`;
}

/**
 * True when `prefix` is `ledger` or an earlier state of it: same genesis, and `ledger` holds
 * every transaction of `prefix` at the same position. Both ledgers must already be validated.
 */
export function isLedgerPrefix(prefix: ProjectLedger, ledger: ProjectLedger): boolean {
  const genesis = (value: ProjectLedger) => value.snapshots.find(({ revision }) => revision === 0);
  if (!canonicalEqual(genesis(prefix), genesis(ledger))) return false;
  const count = prefix.transactions.length;
  if (count > ledger.transactions.length) return false;
  if (count === 0) return true;
  const mine = ledger.transactions[count - 1];
  const theirs = prefix.transactions[count - 1];
  return mine?.id === theirs?.id && mine?.chainChecksum === theirs?.chainChecksum;
}
