import { expect, it } from "vitest";
import { localFileCid } from "../local-blocks.js";

// e2e/identity.test.ts compares more sizes with mistlib itself.
it("computes the CID that storage_add returns", async () => {
  expect(await localFileCid("tc-shared", new TextEncoder().encode("abc"))).toBe("bafyreif63geqq6vb2jphv3652r3rnvyffjqssy3kicflj2svq7t4ywrdxi");
});
