#!/usr/bin/env bun
// CI job safe-e2e-twin (suite-28): throwaway encrypted keystores for the real-Safe tests (src/safe/e2e.test.ts, src/safe/roster.e2e.test.ts) and gas for
// their deployer on the Twin fork. Prints the SAFE_TEST_* environment lines for $GITHUB_ENV: key paths and the passphrase FILE path, never a key or a passphrase.
//   bun src/ci/safe-e2e-keys.ts --dir D --password-file F --rpc URL
import { parseArgs } from "node:util";
import { join } from "node:path";
import { makeRehearsalKeys } from "../rehearsal/keys.ts";

export const SAFE_E2E_KEY_NAMES = ["DEPLOYER", "OWNER_A", "OWNER_B", "OWNER_C", "NEW_D", "NEW_E"] as const;

/** The environment lines the two real-Safe test files read. */
export function safeE2eEnv(dir: string, passwordFile: string, rpc: string): string[] {
  const p = (n: string) => join(dir, n);
  return [
    `SAFE_TEST_RPC=${rpc}`, "SAFE_TEST_CHAIN_ID=918453", `SAFE_TEST_PASSFILE=${passwordFile}`, `SAFE_TEST_DEPLOYER=${p("DEPLOYER")}`,
    `SAFE_TEST_OWNERS=${["OWNER_A", "OWNER_B", "OWNER_C"].map(p).join(",")}`, `SAFE_TEST_NEW_OWNERS=${["NEW_D", "NEW_E"].map(p).join(",")}`,
  ];
}

if (import.meta.main) {
  const { values: f } = parseArgs({ options: { dir: { type: "string" }, "password-file": { type: "string" }, rpc: { type: "string" } } });
  if (!f.dir || !f["password-file"] || !f.rpc) { console.error("usage: safe-e2e-keys.ts --dir D --password-file F --rpc URL"); process.exit(64); }
  const keys = makeRehearsalKeys({ dir: f.dir, passwordFile: f["password-file"], names: [...SAFE_E2E_KEY_NAMES] });
  // 100 ETH of Twin gas for the deployer only: it creates the Safe and pays every execute. The owners sign, they never send.
  const res = await fetch(f.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_setBalance", params: [keys.addresses.DEPLOYER, "0x56BC75E2D63100000"] }) });
  const body = (await res.json()) as { error?: unknown };
  if (!res.ok || body.error) { console.error(`anvil_setBalance failed: ${JSON.stringify(body.error ?? res.status)}`); process.exit(1); }
  console.log(safeE2eEnv(f.dir, f["password-file"], f.rpc).join("\n"));
}
