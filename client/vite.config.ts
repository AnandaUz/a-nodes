/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { existsSync } from "fs";
import { resolve } from "path";

export default defineConfig(({ command }) => {
  const localUiDir = resolve(__dirname, "../../a-ui/src");
  const isLocalUiDev = command === "serve" && existsSync(localUiDir);

  return {
  test: {
    environment: "happy-dom",
    globals: true,
    pool: "vmThreads",
  },
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    },
    ...(isLocalUiDev
      ? {
          fs: {
            allow: [resolve(__dirname, ".."), resolve(__dirname, "../../a-ui")],
          },
        }
      : {}),
  },
  optimizeDeps: {
    exclude: ["a-ui"],
  },
  css: {
    devSourcemap: true,
  },
  resolve: {
    alias: {
      // Теперь символ @ заменяет путь до папки src
      "@": resolve(__dirname, "./src"),
      "@components": resolve(__dirname, "./src/components"),
      "@pages": resolve(__dirname, "./src/pages"),
      "@assets": resolve(__dirname, "./src/assets"),
      "@styles": resolve(__dirname, "./src/styles"),
      "@shared": resolve(__dirname, "../shared"),
      "@services": resolve(__dirname, "./src/services"),
      "@features": resolve(__dirname, "./src/features"),
      ...(isLocalUiDev
        ? {
            "a-ui/c-stepper": resolve(localUiDir, "components/c-stepper/index.ts"),
            "a-ui": resolve(localUiDir, "index.ts"),
          }
        : {}),
    },
  },
  build: {
    assetsInlineLimit: 4096, // файлы меньше 4kb встраиваются как base64
  },
  };
});
