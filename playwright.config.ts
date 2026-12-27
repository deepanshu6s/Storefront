import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const useSystemChrome = process.env.CI !== 'true' && existsSync('/usr/bin/google-chrome');

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4173',
    headless: true,
    // Keep traces/video off so auth cookies and access JWTs are never written to disk artifacts.
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
    ...(useSystemChrome ? { channel: 'chrome' } : {}),
    launchOptions: {
      args: ['--disable-dev-shm-usage'],
    },
  },
});
