import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// base: "./" -> 빌드 결과(dist)를 어느 폴더·주소에 올려도 동작
// --mode single -> JS·CSS를 모두 넣은 HTML 한 파일(dist-html/index.html). npm run html 참고
export default defineConfig(({ mode }) => ({
  base: "./",
  define: { __BUILD_TIME__: JSON.stringify(new Date().toISOString()) },
  plugins: mode === "single" ? [react(), tailwindcss(), viteSingleFile()] : [react(), tailwindcss()],
  server: { port: 5173 },
  publicDir: mode === "single" ? false : "public",
  build: mode === "single" ? { outDir: "dist-html", chunkSizeWarningLimit: 4000 } : { chunkSizeWarningLimit: 1500 },
}));
