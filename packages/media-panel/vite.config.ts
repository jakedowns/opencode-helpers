import { defineConfig } from "vite";
import { gui } from "@opencode/plugin/gui/vite";

export default defineConfig({
  // The panel footer shows this, so a window reload either shows the new stamp or
  // it does not: that answers "did the rebuild get picked up" without a debugger.
  define: { __MEDIA_BUILD__: JSON.stringify(new Date().toISOString()) },
  plugins: [gui({ entry: "src/gui.tsx", outFile: "dist/gui-experimental.cjs" })],
});
