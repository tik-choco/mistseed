import { expect, it, vi } from "vitest";
import { createDidIdentity, IdentityError, pairWithDevice, pairingError } from "../identity.js";
import { createSharedMistaiNode } from "../mistai-node.js";

// Invalid codes must be rejected before attempting to create the default node.
vi.mock("../mistai-node.js", () => ({
  createSharedMistaiNode: vi.fn(() => { throw new Error("Adapter unavailable"); }),
}));

it("reports an invalid pairing code without creating the default node", async () => {
  const leaf = await createDidIdentity();
  const result = await pairWithDevice({ app: "example", leaf: leaf.did, code: "short" }).catch(error => error);
  expect(result).toBeInstanceOf(IdentityError);
  expect(result).toMatchObject({ code: "INVALID_PAIRING_CODE", message: "The pairing code is invalid." });
  expect(pairingError(result)).toBe("code");
  expect(createSharedMistaiNode).not.toHaveBeenCalled();
});
