import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { createHash } from "node:crypto";

interface TestKeys {
  ceSecret: string;
  cePublic: string;
  ceKeyId: string;
  officialSecret: string;
  officialPublic: string;
  collectorUrl: string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/** Fictional legal documents for tests (the real ones are written in /legal by the Owner). */
const manifest = (docs: string[]) =>
  JSON.stringify(docs.map((doc) => ({ doc, version: "2026-11-28", language: "zh-TW", sha256: sha(`test:${doc}`), status: "draft", effective_at: null })));

// Tests run inside the real workerd runtime with local (Miniflare) D1 and R2. Nothing touches Cloudflare.
export default defineConfig({
  plugins: [
    cloudflareTest(async (ctx) => {
      const migrations = await readD1Migrations("./migrations");
      const keys = ctx.inject<TestKeys>("testKeys");
      return {
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          bindings: {
            ENVIRONMENT: "development",
            GITHUB_OAUTH_CLIENT_ID: "Iv1.test-client-id",
            GITHUB_BOT_LOGIN: "cyw-bot",
            OFFICIAL_MAINTAINER_USER_IDS: "01JDZZZZZZZZZZZZZZZZZZZZZ1",
            GITHUB_TOKEN: "test-github-token-SECRET",
            GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
            TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
            TURNSTILE_SECRET_KEY: "test-turnstile-secret",
            IP_HASH_SECRET: "test-ip-hash-secret",
            TOTP_ENCRYPTION_KEY: "test-totp-key",
            LEGAL_MANIFEST_OFFICIAL: manifest(["terms", "privacy"]),
            LEGAL_MANIFEST_CE: manifest(["terms", "privacy", "community", "developer", "publishing"]),
            OFFICIAL_LEGAL_SIGNING_KEY: keys.officialSecret,
            CE_ROOT_SIGNING_KEY: keys.ceSecret,
            TEST_CE_ROOT_PUBLIC: keys.cePublic,
            TEST_CE_ROOT_KEY_ID: keys.ceKeyId,
            TEST_OFFICIAL_PUBLIC: keys.officialPublic,
            TEST_COLLECTOR_URL: keys.collectorUrl,
            TEST_MIGRATIONS: migrations,
          },
        },
      };
    }),
  ],
  test: {
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
    include: ["test/**/*.test.ts"],
    testTimeout: 60000,
  },
});
