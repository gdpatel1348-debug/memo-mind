import { defineConfig,devices } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const installedChrome="C:/Program Files/Google/Chrome/Application/chrome.exe";
export default defineConfig({
  testDir:"./tests",
  testMatch:"**/*.spec.ts",
  fullyParallel:false,
  workers:1,
  timeout:45000,
  use:{
    ...devices["Desktop Chrome"],baseURL:process.env.MEMOMIND_TEST_URL??"http://localhost:3000",
    launchOptions:{...(existsSync(installedChrome)?{executablePath:installedChrome}:{}),args:["--use-fake-device-for-media-stream","--use-file-for-fake-audio-capture="+resolve("fixtures/harbor-review.wav")]},
    reducedMotion:"reduce",trace:"retain-on-failure",screenshot:"only-on-failure"
  },
  reporter:"list",
});
