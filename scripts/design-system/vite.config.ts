import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { applyPlugin } from "./server/apply-plugin";
import { stubsPlugin } from "./server/stubs-plugin";

export default defineConfig({
	plugins: [stubsPlugin(), tailwindcss(), viteReact(), applyPlugin()],
	root: import.meta.dirname,
	server: { port: 3200 },
});
