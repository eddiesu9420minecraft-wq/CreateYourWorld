import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";

/** Produced by test/global-setup.ts with THROWAWAY keys. No root private key is passed to the Worker. */
type TestKeys = Record<string, string>;

// Tests run inside the real workerd runtime with local (Miniflare) D1 and R2. Nothing touches Cloudflare.
export default defineConfig({
  plugins: [
    cloudflareTest(async (ctx) => {
      const migrations = await readD1Migrations("./migrations");
      const k = ctx.inject<TestKeys>("testKeys");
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
            // legal: official pre-signed offline (throwaway "Pikara" key), CE entries signed online
            LEGAL_MANIFEST_OFFICIAL_SIGNED: k.officialSigned,
            LEGAL_MANIFEST_CE: k.ceManifest,
            // CE short-term signing key + root-issued cert and revocations
            CE_SIGNING_KEY: k.ceSigningKey,
            CE_SIGNING_CERT: k.ceSigningCert,
            CE_REVOCATIONS: k.ceRevocations,
            // test-only material (public keys and pre-built variants; never read by src/)
            TEST_CE_ROOT_PUBLIC: k.ceRootPublic,
            TEST_CE_SIGNING_PUBLIC: k.ceSigningPublic,
            TEST_CE_SIGNING_KEY_ID: k.ceSigningKeyId,
            TEST_PIKARA_PUBLIC: k.pikaraPublic,
            TEST_OTHER_PIKARA_PUBLIC: k.otherPikaraPublic,
            TEST_OFFICIAL_SIGNED_BAD_HASH: k.officialSignedBadHash,
            TEST_CERT_EXPIRED: k.certExpired,
            TEST_CERT_FUTURE: k.certFuture,
            TEST_CERT_WRONG_KEY: k.certWrongKey,
            TEST_CERT_INDEX_ONLY: k.certIndexOnly,
            TEST_CERT_LEGAL_ONLY: k.certLegalOnly,
            TEST_REVOCATIONS_SERIAL: k.revocationsRevokingSerial,
            TEST_REVOCATIONS_KEY_ID: k.revocationsRevokingKeyId,
            TEST_COLLECTOR_URL: k.collectorUrl,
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
