// Safe roster changes: add an owner, remove an owner, swap one owner key for another (a key rotation), change the threshold.
// Each is ONE Safe transaction whose target is the Safe itself (OwnerManager, `authorized`: only the Safe may call it), signed by the
// current threshold. There is no timelock delay: the Safe administers itself. The govern rows of the vaults system (govern.ts) and the
// Safe CLI (cli.ts, the fund system's tool) both build their calls here, so the two tools enforce the same rules.
//
// Three checks, all before anything is proposed or signed:
//   1. the Safe's own rules (safeRuleProblem): a call the Safe would revert is never sent (GS201 to GS205);
//   2. the roster policy on the roster AFTER the change (rosterPolicyProblem, PRODUCTION_ROSTER by default): at least 3 owners,
//      threshold from 2 to N-1, so no change can leave one key able to act alone or one lost key able to freeze the Safe;
//   3. the read-back after the execute (rosterChangeEffect) against the change's own arguments, never against a sheet.
import { decodeFunctionData, encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { SafeToolError } from "./errors.ts";
import { PRODUCTION_ROSTER, validateRoster, type RosterPolicy } from "./safe.ts";
import { ZERO_ADDRESS } from "./constants.ts";

/** The Safe's linked-list head marker (`SENTINEL_OWNERS` in OwnerManager): the predecessor of the first owner, and never an owner itself. */
export const SAFE_SENTINEL_OWNER = "0x0000000000000000000000000000000000000001" as Address;

export const SAFE_OWNER_ABI = parseAbi([
  "function addOwnerWithThreshold(address owner, uint256 _threshold)",
  "function removeOwner(address prevOwner, address owner, uint256 _threshold)",
  "function swapOwner(address prevOwner, address oldOwner, address newOwner)",
  "function changeThreshold(uint256 _threshold)",
]);

/** The Safe CLI's action names for a roster change, one per OwnerManager function. */
export const ROSTER_ACTIONS = ["addOwner", "removeOwner", "swapOwner", "changeThreshold"] as const;
export type RosterAction = (typeof ROSTER_ACTIONS)[number];
export const isRosterAction = (a: string | undefined): a is RosterAction => (ROSTER_ACTIONS as readonly string[]).includes(a ?? "");

/** What a roster change wants. The predecessor the Safe's linked list needs is chain state, not an argument: buildRosterCall reads it from the live owner list. */
export type RosterChange =
  | { kind: "addOwner"; owner: Address; threshold: bigint }
  | { kind: "removeOwner"; owner: Address; threshold: bigint }
  | { kind: "swapOwner"; oldOwner: Address; newOwner: Address }
  | { kind: "changeThreshold"; threshold: bigint };

/** The Safe's owner list and threshold as the chain reports them (getOwners, getThreshold). */
export interface SafeRoster { owners: readonly Address[]; threshold: bigint }

const lc = (x: string) => x.toLowerCase();
const has = (owners: readonly string[], x: string) => owners.some((y) => lc(y) === lc(x));

/** The state a roster change leaves behind, in words (log lines and refusals). */
export function describeRosterChange(c: RosterChange): string {
  switch (c.kind) {
    case "addOwner": return `${c.owner} is an owner and the threshold is ${c.threshold}`;
    case "removeOwner": return `${c.owner} is not an owner and the threshold is ${c.threshold}`;
    case "swapOwner": return `${c.newOwner} is an owner in place of ${c.oldOwner}`;
    case "changeThreshold": return `the threshold is ${c.threshold}`;
  }
}

/**
 * The roster the change would leave, computed from the live roster. Order follows OwnerManager: an added owner goes to the head of the list,
 * a swapped-in owner takes the old owner's place.
 */
export function rosterAfter(c: RosterChange, live: SafeRoster): SafeRoster {
  switch (c.kind) {
    case "addOwner": return { owners: [c.owner, ...live.owners], threshold: c.threshold };
    case "removeOwner": return { owners: live.owners.filter((o) => lc(o) !== lc(c.owner)), threshold: c.threshold };
    case "swapOwner": return { owners: live.owners.map((o) => (lc(o) === lc(c.oldOwner) ? c.newOwner : o)), threshold: live.threshold };
    case "changeThreshold": return { owners: live.owners, threshold: c.threshold };
  }
}

/**
 * The read-back of a roster change against its own arguments: what the live roster says about the owner change and about the threshold.
 * Both true: the change is in effect (a rerun sends nothing). Before the send the same reading decides whether there is anything to send.
 */
export function rosterChangeEffect(c: RosterChange, live: SafeRoster): { owner: boolean; threshold: boolean; problems: string[] } {
  const problems: string[] = [];
  let owner = true, threshold = true;
  switch (c.kind) {
    case "addOwner": owner = has(live.owners, c.owner); if (!owner) problems.push(`${c.owner} is not an owner`); break;
    case "removeOwner": owner = !has(live.owners, c.owner); if (!owner) problems.push(`${c.owner} is still an owner`); break;
    case "swapOwner": owner = !has(live.owners, c.oldOwner) && has(live.owners, c.newOwner); if (!owner) problems.push(`the swap ${c.oldOwner} -> ${c.newOwner} is not in effect`); break;
    case "changeThreshold": break;
  }
  if ("threshold" in c) { threshold = live.threshold === c.threshold; if (!threshold) problems.push(`getThreshold is ${live.threshold}, want ${c.threshold}`); }
  return { owner, threshold, problems };
}

/**
 * The rules the Safe contract (OwnerManager) enforces on the change, checked here so a transaction the Safe would revert is never proposed or signed:
 * GS201 (threshold above the owner count after the change), GS202 (threshold 0), GS203 (the zero address, the sentinel or the Safe itself as an owner),
 * GS204 (already an owner), GS205 (the owner to remove or swap out is not an owner). Returns the problem, or undefined when the Safe would accept the call.
 */
export function safeRuleProblem(c: RosterChange, live: SafeRoster, safe: Address): string | undefined {
  const invalid = (x: Address) => lc(x) === lc(ZERO_ADDRESS) || lc(x) === lc(SAFE_SENTINEL_OWNER) || lc(x) === lc(safe);
  const n = BigInt(live.owners.length);
  if ("threshold" in c && c.threshold < 1n) return `threshold ${c.threshold} is below 1 (GS202)`;
  switch (c.kind) {
    case "addOwner":
      if (invalid(c.owner)) return `${c.owner} cannot be an owner (GS203)`;
      if (has(live.owners, c.owner)) return `${c.owner} is already an owner (GS204)`;
      if (c.threshold > n + 1n) return `threshold ${c.threshold} is above the owner count after the change (${n + 1n}) (GS201)`;
      return undefined;
    case "removeOwner":
      if (!has(live.owners, c.owner)) return `${c.owner} is not an owner (GS205)`;
      if (c.threshold > n - 1n) return `threshold ${c.threshold} is above the owner count after the change (${n - 1n}) (GS201)`;
      return undefined;
    case "swapOwner":
      if (invalid(c.newOwner)) return `${c.newOwner} cannot be an owner (GS203)`;
      if (has(live.owners, c.newOwner)) return `${c.newOwner} is already an owner (GS204)`;
      if (!has(live.owners, c.oldOwner)) return `${c.oldOwner} is not an owner (GS205)`;
      return undefined;
    case "changeThreshold":
      if (c.threshold > n) return `threshold ${c.threshold} is above the owner count (${n}) (GS201)`;
      return undefined;
  }
}

/**
 * The roster policy on the roster the change leaves (PRODUCTION_ROSTER: at least 3 owners, threshold from 2 to N-1, no owner that is also an
 * operational key). Returns the problem, or undefined when the roster after the change is allowed.
 */
export function rosterPolicyProblem(c: RosterChange, live: SafeRoster, policy: RosterPolicy = PRODUCTION_ROSTER, forbidden: Record<string, string | undefined> = {}): string | undefined {
  const after = rosterAfter(c, live);
  try { validateRoster([...after.owners], Number(after.threshold), policy, forbidden); return undefined; }
  catch (e) { if (e instanceof SafeToolError) return `the roster after the change (${after.threshold} of ${after.owners.length}) breaks the roster policy: ${e.message}`; throw e; }
}

/** The one Safe call of a roster change. `owners` is the Safe's owner list on chain, for the predecessor the Safe's linked list needs. */
export function buildRosterCall(c: RosterChange, safe: Address, owners: readonly Address[]): { to: Address; data: Hex; label: string } {
  const prevOf = (o: Address): Address => {
    const i = owners.findIndex((x) => lc(x) === lc(o));
    if (i < 0) throw new SafeToolError("BAD_INPUT", `${o} is not an owner of the Safe`);
    return i === 0 ? SAFE_SENTINEL_OWNER : owners[i - 1]!;
  };
  const to = getAddress(safe);
  switch (c.kind) {
    case "addOwner": return { to, label: `safe.addOwnerWithThreshold(${c.owner}, ${c.threshold})`, data: encodeFunctionData({ abi: SAFE_OWNER_ABI, functionName: "addOwnerWithThreshold", args: [c.owner, c.threshold] }) };
    case "removeOwner": return { to, label: `safe.removeOwner(${c.owner}, ${c.threshold})`, data: encodeFunctionData({ abi: SAFE_OWNER_ABI, functionName: "removeOwner", args: [prevOf(c.owner), c.owner, c.threshold] }) };
    case "swapOwner": return { to, label: `safe.swapOwner(${c.oldOwner} -> ${c.newOwner})`, data: encodeFunctionData({ abi: SAFE_OWNER_ABI, functionName: "swapOwner", args: [prevOf(c.oldOwner), c.oldOwner, c.newOwner] }) };
    case "changeThreshold": return { to, label: `safe.changeThreshold(${c.threshold})`, data: encodeFunctionData({ abi: SAFE_OWNER_ABI, functionName: "changeThreshold", args: [c.threshold] }) };
  }
}

/** The roster change a Safe calldata encodes, or undefined when it is not one of the four OwnerManager calls. */
export function decodeRosterCall(data: Hex): RosterChange | undefined {
  let d;
  try { d = decodeFunctionData({ abi: SAFE_OWNER_ABI, data }); } catch { return undefined; }
  switch (d.functionName) {
    case "addOwnerWithThreshold": return { kind: "addOwner", owner: getAddress(d.args[0]), threshold: d.args[1] };
    case "removeOwner": return { kind: "removeOwner", owner: getAddress(d.args[1]), threshold: d.args[2] };
    case "swapOwner": return { kind: "swapOwner", oldOwner: getAddress(d.args[1]), newOwner: getAddress(d.args[2]) };
    case "changeThreshold": return { kind: "changeThreshold", threshold: d.args[0] };
  }
}

/** Parses the Safe CLI flags of a roster action (--owner, --old-owner, --new-owner, --threshold). BAD_INPUT on a missing or malformed value. */
export function rosterChangeFromFlags(action: RosterAction, f: Record<string, string>): RosterChange {
  const addr = (k: string): Address => {
    const v = f[k];
    if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new SafeToolError("BAD_INPUT", `--action ${action} needs --${k} ADDRESS${v ? `, got '${v}'` : ""}`);
    return getAddress(v);
  };
  const thr = (): bigint => {
    const v = f.threshold;
    if (!v || !/^[1-9][0-9]*$/.test(v)) throw new SafeToolError("BAD_INPUT", `--action ${action} needs --threshold N (a positive integer)${v ? `, got '${v}'` : ""}`);
    return BigInt(v);
  };
  switch (action) {
    case "addOwner": return { kind: action, owner: addr("owner"), threshold: thr() };
    case "removeOwner": return { kind: action, owner: addr("owner"), threshold: thr() };
    case "swapOwner": return { kind: action, oldOwner: addr("old-owner"), newOwner: addr("new-owner") };
    case "changeThreshold": return { kind: action, threshold: thr() };
  }
}

/**
 * Every check of a roster change against the live roster, in order: anything to do (in effect already: returns "in-effect"), a change half in effect
 * (refused: the Safe would revert it), the Safe's own rules, the roster policy. Throws ROSTER_INVALID with the reason; returns "send" when the change may go.
 */
export function checkRosterChange(c: RosterChange, live: SafeRoster, safe: Address, policy: RosterPolicy = PRODUCTION_ROSTER, forbidden: Record<string, string | undefined> = {}): "send" | "in-effect" {
  const before = rosterChangeEffect(c, live);
  if (before.owner && before.threshold) return "in-effect";
  if (before.owner && c.kind !== "changeThreshold") {
    throw new SafeToolError("ROSTER_INVALID", `the owner change is already in effect (${describeRosterChange(c)}), only the threshold differs (${before.problems.join(", ")}). The Safe would revert the call: change the threshold instead. Nothing was sent`);
  }
  const rule = safeRuleProblem(c, live, safe);
  if (rule !== undefined) throw new SafeToolError("ROSTER_INVALID", `the Safe would revert this change: ${rule}. Nothing was sent`, { problem: rule });
  const pol = rosterPolicyProblem(c, live, policy, forbidden);
  if (pol !== undefined) throw new SafeToolError("ROSTER_INVALID", `${pol}. Nothing was sent`, { problem: pol });
  return "send";
}

/**
 * Where a roster change may run. Owner question 2 (runbook section 9, issue 1645) keeps Base mainnet production closed; the owner opened Base
 * mainnet REHEARSALS (Deploy 4) on 2026-12-02 so the rotation, the expansion and the reduction are rehearsed on real contracts. Every other
 * chain the tool accepts (the Twin chain, a local anvil) is open.
 */
export function assertRosterChangeAllowed(chainId: number, kind: string | undefined, mainnetChainId: number): void {
  if (chainId !== mainnetChainId) return;
  if (kind === "rehearsal") return;
  throw new SafeToolError("CALL_NOT_ALLOWED", `a Safe roster change on chain ${chainId} runs only on a rehearsal deployment (--deployment-kind rehearsal); production Base is closed until the owner decides otherwise (owner question 2, issue 1645)`, { chainId, kind: kind ?? "none" });
}

/** The Safe's live roster, read from the chain (never the handle's cached owners: a roster change in the same process moves it). */
export async function readRoster(client: { readContract: (a: any) => Promise<unknown> }, safe: Address): Promise<SafeRoster> {
  const abi = parseAbi(["function getOwners() view returns (address[])", "function getThreshold() view returns (uint256)"]);
  const [owners, threshold] = await Promise.all([
    client.readContract({ address: safe, abi, functionName: "getOwners" }) as Promise<readonly Address[]>,
    client.readContract({ address: safe, abi, functionName: "getThreshold" }) as Promise<bigint>,
  ]);
  return { owners: owners.map((o) => getAddress(o)), threshold: BigInt(threshold) };
}
