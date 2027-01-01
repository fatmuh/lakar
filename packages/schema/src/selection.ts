// Ephemeral selection (AD-9): the shape of node addresses the viewer may send and the agent reads. Address = stored ID
// (8 characters `[A-Za-z0-9]`) or AD-12 composite address `<instanceId>/<masterNodeId>[/…]`. Never stored.

/** Node address: an ID, or IDs separated by `/` (AD-12 composite address). */
export const NODE_ADDRESS_PATTERN = /^[A-Za-z0-9]{8}(?:\/[A-Za-z0-9]{8})*$/;

/** Maximum number of addresses in one selection. */
export const SELECTION_MAX = 500;

/** `true` when `v` has the shape of a valid node address (node existence is not checked). */
export function isNodeAddress(v: unknown): v is string {
  return typeof v === 'string' && NODE_ADDRESS_PATTERN.test(v);
}
