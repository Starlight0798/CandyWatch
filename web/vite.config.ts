import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "./",
  plugins: [
    tailwindcss(),
    {
      name: "candywatch-notices",
      apply: "build",
      generateBundle() {
        const source = ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]
          .map((name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8"))
          .join("\n\n");
        this.emitFile({ type: "asset", fileName: "licenses.txt", source });
      },
    },
  ],
});
