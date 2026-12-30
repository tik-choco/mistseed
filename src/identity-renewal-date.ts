/**
 * Shared DIDs created before this time are offered a new key (docs/identity-key-store.md#renewing-the-shared-did). ISO 8601, UTC.
 * The only place that holds it. While it is undefined, nothing is offered and `renewSharedDid` refuses. Set it only when every
 * app of the origin has been deployed with a mistseed that keeps the shared record in the key-value store, and in the order given there.
 */
export const RENEW_DIDS_CREATED_BEFORE: string | undefined = undefined;
