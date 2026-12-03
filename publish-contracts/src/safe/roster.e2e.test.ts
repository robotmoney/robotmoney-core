// Safe roster changes against a REAL SafeL2 1.4.1 on the Twin chain (918453), through the Safe CLI itself (cli.ts main: propose, sign, execute, roster).
// The CI job safe-roster-twin (suite-28) starts a Twin fork, makes the keystores and runs this file; it is skipped when the environment is not set.
//   SAFE_TEST_RPC            Twin chain RPC. Base mainnet is refused.
//   SAFE_TEST_DEPLOYER       keystore path of a funded account (creates the Safe, pays for every execute)
//   SAFE_TEST_OWNERS         three owner keystore paths, comma-separated: the Safe starts 2 of these 3
//   SAFE_TEST_NEW_OWNERS     two more keystore paths, comma-separated: D (the expansion) and E (D's rotated key)
//   SAFE_TEST_PASSFILE       0600 file holding the passphrase shared by those keystores
// The run, in order: expand 2/3 -> 2/4 (add D), raise 2/4 -> 3/4, rotate D -> E (signed by D: the new owner signs), D refused, lower 3/4 -> 2/4 (signed
// by E), reduce 2/4 -> 2/3 (remove E): the Safe ends on its starting roster. Then the refusals: below 3 owners, threshold N, a rerun sends nothing.
import { describe, expect, test } from "bun:test";
import { getAddress, type Address } from "viem";
import { MAINNET_CHAIN_ID, TWIN_CHAIN_ID } from "../chains.ts";
import { main } from "./cli.ts";
import { SafeRevertError, SafeToolError } from "./errors.ts";
import { addSignature, checkSignaturesOnChain, connectSafe, createSafe, keystoreSigner, readBundle, signTx, type Signer } from "./index.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RPC = process.env.SAFE_TEST_RPC;
const CHAIN_ID = Number(process.env.SAFE_TEST_CHAIN_ID ?? TWIN_CHAIN_ID);
const enabled = Boolean(RPC && process.env.SAFE_TEST_DEPLOYER && process.env.SAFE_TEST_OWNERS && process.env.SAFE_TEST_NEW_OWNERS && process.env.SAFE_TEST_PASSFILE) && CHAIN_ID !== MAINNET_CHAIN_ID;

describe.skipIf(!enabled)("Safe roster changes on a real SafeL2 1.4.1 through the Safe CLI", () => {
  const pass = process.env.SAFE_TEST_PASSFILE ?? "";
  const spec = (path: string) => `keystore:${path}:${pass}`;
  const ownerPaths = (process.env.SAFE_TEST_OWNERS ?? "").split(",");
  const [dPath, ePath] = (process.env.SAFE_TEST_NEW_OWNERS ?? "").split(",") as [string, string];
  const deployerPath = process.env.SAFE_TEST_DEPLOYER ?? "";
  const dir = mkdtempSync(join(tmpdir(), "safe-roster-e2e-"));
  let safe: Address, owners: Address[], D: Address, E: Address, dSigner: Signer;
  const base = () => ["--rpc", RPC!, "--chain-id", String(CHAIN_ID), "--safe", safe];
  const cli = (cmd: string, ...flags: string[]) => main([cmd, ...base(), ...flags]);
  const roster = async () => { const h = await connectSafe({ rpcUrl: RPC!, chainId: CHAIN_ID, safeAddress: safe }); return { owners: h.owners.map((o) => o.toLowerCase()).sort(), threshold: h.threshold, nonce: await h.nonce() }; };
  const sorted = (xs: string[]) => xs.map((x) => x.toLowerCase()).sort();

  /** One roster change through the CLI: propose, one `sign` per signer path, execute by the deployer. */
  async function change(name: string, action: string[], signerPaths: string[]): Promise<string> {
    const out = join(dir, `${name}.json`);
    expect(await cli("propose", "--action", ...action, "--out", out)).toBe(0);
    for (const p of signerPaths) expect(await main(["sign", "--rpc", RPC!, "--chain-id", String(CHAIN_ID), "--bundle", out, "--signer", spec(p)])).toBe(0);
    expect(await main(["execute", "--rpc", RPC!, "--chain-id", String(CHAIN_ID), "--bundle", out, "--signer", spec(deployerPath)])).toBe(0);
    expect(readBundle(out).executed?.tx_hash).toMatch(/^0x[0-9a-f]{64}$/);
    return out;
  }

  test("create a 2 of 3 Safe through the canonical factory", async () => {
    const deployer = await keystoreSigner({ path: deployerPath, passphrase: { file: pass } });
    owners = await Promise.all(ownerPaths.map(async (p) => getAddress(await (await keystoreSigner({ path: p, passphrase: { file: pass } })).address())));
    dSigner = await keystoreSigner({ path: dPath, passphrase: { file: pass } });
    D = getAddress(await dSigner.address());
    E = getAddress(await (await keystoreSigner({ path: ePath, passphrase: { file: pass } })).address());
    const res = await createSafe({ rpcUrl: RPC!, chainId: CHAIN_ID, owners, threshold: 2, deployer, deploySha: "roster-e2e", saltNonce: String(Date.now()) });
    expect(res.created).toBe(true);
    safe = res.handle!.address;
    expect(await roster()).toMatchObject({ owners: sorted(owners), threshold: 2, nonce: 0 });
  }, 180_000);

  test("expansion: add D at threshold 2 (2 of 4)", async () => {
    await change("add-d", ["addOwner", "--owner", D, "--threshold", "2"], ownerPaths.slice(0, 2));
    expect(await roster()).toMatchObject({ owners: sorted([...owners, D]), threshold: 2 });
  }, 180_000);

  test("threshold raise: 3 of 4", async () => {
    await change("threshold-3", ["changeThreshold", "--threshold", "3"], ownerPaths.slice(0, 2));
    expect((await roster()).threshold).toBe(3);
  }, 180_000);

  test("key rotation: swap D for E, signed by two original owners and D itself", async () => {
    await change("swap-d-e", ["swapOwner", "--old-owner", D, "--new-owner", E], [ownerPaths[0]!, ownerPaths[1]!, dPath]);
    expect(await roster()).toMatchObject({ owners: sorted([...owners, E]), threshold: 3 });
  }, 180_000);

  test("the rotated-out key is refused: by the tool before it signs, and by the Safe itself (GS026)", async () => {
    const out = join(dir, "probe.json");
    expect(await cli("propose", "--action", "changeThreshold", "--threshold", "2", "--out", out)).toBe(0);
    const h = await connectSafe({ rpcUrl: RPC!, chainId: CHAIN_ID, safeAddress: safe });
    const bundle = readBundle(out);
    const tool = await signTx(h, bundle, dSigner).catch((e) => e);
    expect(tool).toBeInstanceOf(SafeToolError);
    expect((tool as SafeToolError).code).toBe("NOT_OWNER");
    const forced = await signTx(h, bundle, dSigner, { allowNonOwner: true, skipChainChecks: true });
    const chain = await checkSignaturesOnChain(h, forced, forced.signatures, 1).catch((e) => e);
    expect(chain).toBeInstanceOf(SafeRevertError);
    expect((chain as SafeRevertError).gsCode).toBe("GS026");
  }, 180_000);

  test("threshold lower: 2 of 4, signed by E (the rotated-in key signs)", async () => {
    // the probe bundle above is this very change at this nonce: sign and execute it
    const out = join(dir, "probe.json");
    for (const p of [ownerPaths[0]!, ownerPaths[1]!, ePath]) expect(await main(["sign", "--rpc", RPC!, "--chain-id", String(CHAIN_ID), "--bundle", out, "--signer", spec(p)])).toBe(0);
    expect(await main(["execute", "--rpc", RPC!, "--chain-id", String(CHAIN_ID), "--bundle", out, "--signer", spec(deployerPath)])).toBe(0);
    expect((await roster()).threshold).toBe(2);
  }, 180_000);

  test("reduction: remove E at threshold 2 (back to the starting 2 of 3), and the CLI roster check matches it", async () => {
    await change("remove-e", ["removeOwner", "--owner", E, "--threshold", "2"], ownerPaths.slice(0, 2));
    expect(await roster()).toMatchObject({ owners: sorted(owners), threshold: 2 });
    expect(await cli("roster", "--expect-owners", owners.join(","), "--expect-threshold", "2")).toBe(0);
    const bad = await cli("roster", "--expect-owners", [...owners, E].join(","), "--expect-threshold", "2").catch((e) => e);
    expect((bad as SafeToolError).code).toBe("VERIFY_FAILED");
  }, 180_000);

  test("refusals send nothing: below 3 owners, threshold N, threshold 1; a rerun of a done change sends nothing", async () => {
    const before = (await roster()).nonce;
    for (const action of [["removeOwner", "--owner", owners[2]!, "--threshold", "2"], ["changeThreshold", "--threshold", "3"], ["changeThreshold", "--threshold", "1"]]) {
      const e = await cli("propose", "--action", ...action, "--out", join(dir, `refused-${action[0]}-${action.at(-1)}.json`)).catch((x) => x);
      expect((e as SafeToolError).code).toBe("ROSTER_INVALID");
    }
    expect(await cli("propose", "--action", "removeOwner", "--owner", E, "--threshold", "2", "--out", join(dir, "remove-e.json"))).toBe(0); // in effect
    expect(await main(["execute", "--rpc", RPC!, "--chain-id", String(CHAIN_ID), "--bundle", join(dir, "remove-e.json"), "--signer", spec(deployerPath)])).toBe(0); // already executed
    expect((await roster()).nonce).toBe(before);
  }, 180_000);
});
