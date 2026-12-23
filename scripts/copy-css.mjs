// An `exports` target must be inside this package, so the stylesheets of the bundled libraries are copied into dist.
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const copies = {
  "@tik-choco/mistai/ui.css": "mistai/ui.css",
  "@tik-choco/mistvault/ui.css": "mistvault/ui.css",
  "@tik-choco/mistvault/elements.css": "mistvault/elements.css",
};
for (const [from, to] of Object.entries(copies)) {
  copyFileSync(fileURLToPath(import.meta.resolve(from)), fileURLToPath(new URL(`../dist/${to}`, import.meta.url)));
}
