// Reads a CID with the mistseed and mistlib-web of the checked build, on the app's origin. It joins no
// room, so only blocks that are already in this browser can be read.
import { storage_get } from "@tik-choco/mistlib-web";
import { configureNode, ensureNode } from "@tik-choco/mistseed/node";

configureNode({ app: "tc-meeting" });
globalThis.readCid = async cid => {
  await ensureNode();
  return new TextDecoder().decode(await storage_get(cid));
};
