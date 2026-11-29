// Fail-closed cluster check: the server only works against Solana devnet.
// Pure (the RPC call, the local-validator exception and the log are
// parameters) so both paths are unit-tested. See env.ts for the wiring.

export const NOT_DEVNET_MESSAGE = "RPC is not Solana devnet";

/** SOLANA_RPC_URL points at another cluster. The message never carries the URL. */
export class NotDevnetError extends Error {
  constructor() {
    super(NOT_DEVNET_MESSAGE);
    this.name = "NotDevnetError";
  }
}

export interface ClusterCheckDeps {
  getGenesisHash: () => Promise<string>;
  expected: string;
  /** Local validator exception, for end-to-end tests only. */
  localAllowed: () => boolean;
  /** Receives the mismatching genesis hash (public data), never the RPC URL. */
  log: (message: string) => void;
}

/**
 * `ensure()` asks the RPC for its genesis hash on first use and keeps it:
 * a mismatch is remembered and refused on every call without asking again.
 * A failed call (network, 429) is not remembered, so the next call asks again.
 */
export function createDevnetCheck(deps: ClusterCheckDeps): { ensure: () => Promise<void> } {
  let genesis: Promise<string> | null = null;
  return {
    async ensure() {
      genesis ??= deps.getGenesisHash().catch((e) => {
        genesis = null;
        throw e;
      });
      const h = await genesis;
      if (h !== deps.expected && !deps.localAllowed()) {
        deps.log(`RPC genesis hash ${h} does not match devnet ${deps.expected}; refusing to serve`);
        throw new NotDevnetError();
      }
    },
  };
}
