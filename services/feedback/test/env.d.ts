import type { D1Migration } from "cloudflare:test";
import type { Env as WorkerEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
      TEST_CE_ROOT_PUBLIC: string;
      TEST_CE_SIGNING_PUBLIC: string;
      TEST_CE_SIGNING_KEY_ID: string;
      TEST_PIKARA_PUBLIC: string;
      TEST_OTHER_PIKARA_PUBLIC: string;
      TEST_OFFICIAL_SIGNED_BAD_HASH: string;
      TEST_CERT_EXPIRED: string;
      TEST_CERT_FUTURE: string;
      TEST_CERT_WRONG_KEY: string;
      TEST_CERT_INDEX_ONLY: string;
      TEST_CERT_LEGAL_ONLY: string;
      TEST_REVOCATIONS_SERIAL: string;
      TEST_REVOCATIONS_KEY_ID: string;
      TEST_COLLECTOR_URL: string;
    }
  }
}
export {};
