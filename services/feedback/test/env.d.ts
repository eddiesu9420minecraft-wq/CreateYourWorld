import type { D1Migration } from "cloudflare:test";
import type { Env as WorkerEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
      TEST_CE_ROOT_PUBLIC: string;
      TEST_CE_ROOT_KEY_ID: string;
      TEST_OFFICIAL_PUBLIC: string;
      TEST_COLLECTOR_URL: string;
    }
  }
}
export {};
