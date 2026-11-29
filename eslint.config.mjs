import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypes from "eslint-config-next/typescript";
export default defineConfig([...nextVitals, ...nextTypes, globalIgnores([".next/**", ".next-release/**", ".next-voice/**", ".local/**", "next-env.d.ts", "playwright-report/**", "test-results/**"])]);
