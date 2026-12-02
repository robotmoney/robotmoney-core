// Unit tests of the Safe roster changes (safe/roster.ts): the calls, the Safe's own rules, the roster policy, the chain gate. No chain.
// The same changes against a real Safe 1.4.1 run in roster.e2e.test.ts (CI job safe-roster-twin).
import { describe, expect, test } from "bun:test";
import { decodeFunctionData, getAddress, type Address } from "viem";
import { MAINNET_CHAIN_ID, TWIN_CHAIN_ID } from "../chains.ts";
import { SafeToolError } from "./errors.ts";
import {
  SAFE_OWNER_ABI, SAFE_SENTINEL_OWNER, assertRosterChangeAllowed, buildRosterCall, checkRosterChange, decodeRosterCall, rosterAfter, rosterChangeEffect,
  rosterChangeFromFlags, rosterPolicyProblem, safeRuleProblem, type RosterChange, type SafeRoster,
} from "./roster.ts";

const A = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const SAFE = A(0x5afe);
const [O1, O2, O3, D, E] = [A(0x101), A(0x102), A(0x103), A(0xd), A(0xe)];
const live: SafeRoster = { owners: [O1, O2, O3], threshold: 2n };
const code = (f: () => unknown): string | undefined => { try { f(); return undefined; } catch (e) { return (e as SafeToolError).code; } };

describe("roster calls", () => {
  test("each change builds one call to the Safe itself, with the live predecessor, and decodes back to the same change", () => {
    const changes: RosterChange[] = [
      { kind: "addOwner", owner: D, threshold: 2n },
      { kind: "removeOwner", owner: O2, threshold: 2n },
      { kind: "swapOwner", oldOwner: O3, newOwner: D },
      { kind: "changeThreshold", threshold: 2n },
    ];
    for (const c of changes) {
      const call = buildRosterCall(c, SAFE, live.owners);
      expect(call.to).toBe(SAFE);
      expect(decodeRosterCall(call.data)).toEqual(c);
    }
    const rm = decodeFunctionData({ abi: SAFE_OWNER_ABI, data: buildRosterCall({ kind: "removeOwner", owner: O2, threshold: 2n }, SAFE, live.owners).data });
    expect(rm.args[0]).toBe(O1); // the predecessor of the second owner is the first
    const head = decodeFunctionData({ abi: SAFE_OWNER_ABI, data: buildRosterCall({ kind: "swapOwner", oldOwner: O1, newOwner: D }, SAFE, live.owners).data });
    expect(head.args[0]).toBe(SAFE_SENTINEL_OWNER); // the head's predecessor is the sentinel
  });

  test("a call that is not an OwnerManager call decodes to nothing", () => {
    expect(decodeRosterCall("0x610b5925000000000000000000000000000000000000000000000000000000000000000d")).toBeUndefined(); // enableModule
    expect(decodeRosterCall("0x")).toBeUndefined();
  });

  test("the roster after each change follows OwnerManager: an added owner heads the list, a swapped-in owner takes the old one's place", () => {
    expect(rosterAfter({ kind: "addOwner", owner: D, threshold: 3n }, live)).toEqual({ owners: [D, O1, O2, O3], threshold: 3n });
    expect(rosterAfter({ kind: "removeOwner", owner: O2, threshold: 2n }, live)).toEqual({ owners: [O1, O3], threshold: 2n });
    expect(rosterAfter({ kind: "swapOwner", oldOwner: O2, newOwner: D }, live)).toEqual({ owners: [O1, D, O3], threshold: 2n });
    expect(rosterAfter({ kind: "changeThreshold", threshold: 1n }, live)).toEqual({ owners: [O1, O2, O3], threshold: 1n });
  });
});

describe("the Safe's own rules (a call the Safe would revert is never proposed)", () => {
  test("GS201 to GS205", () => {
    expect(safeRuleProblem({ kind: "changeThreshold", threshold: 4n }, live, SAFE)).toContain("GS201");
    expect(safeRuleProblem({ kind: "addOwner", owner: D, threshold: 5n }, live, SAFE)).toContain("GS201");
    expect(safeRuleProblem({ kind: "removeOwner", owner: O1, threshold: 3n }, live, SAFE)).toContain("GS201");
    expect(safeRuleProblem({ kind: "changeThreshold", threshold: 0n }, live, SAFE)).toContain("GS202");
    expect(safeRuleProblem({ kind: "addOwner", owner: SAFE, threshold: 2n }, live, SAFE)).toContain("GS203");
    expect(safeRuleProblem({ kind: "addOwner", owner: SAFE_SENTINEL_OWNER, threshold: 2n }, live, SAFE)).toContain("GS203");
    expect(safeRuleProblem({ kind: "swapOwner", oldOwner: O1, newOwner: A(0) }, live, SAFE)).toContain("GS203");
    expect(safeRuleProblem({ kind: "addOwner", owner: O2, threshold: 2n }, live, SAFE)).toContain("GS204");
    expect(safeRuleProblem({ kind: "swapOwner", oldOwner: O1, newOwner: O3 }, live, SAFE)).toContain("GS204");
    expect(safeRuleProblem({ kind: "removeOwner", owner: D, threshold: 2n }, live, SAFE)).toContain("GS205");
    expect(safeRuleProblem({ kind: "swapOwner", oldOwner: D, newOwner: E }, live, SAFE)).toContain("GS205");
    expect(safeRuleProblem({ kind: "swapOwner", oldOwner: O1, newOwner: D }, live, SAFE)).toBeUndefined();
  });
});

describe("the roster policy on the roster after the change (3+ owners, threshold 2 to N-1)", () => {
  test("expansion, a raise to N-1, a rotation and a reduction back to 3 pass", () => {
    expect(rosterPolicyProblem({ kind: "addOwner", owner: D, threshold: 2n }, live)).toBeUndefined();
    const four: SafeRoster = { owners: [D, O1, O2, O3], threshold: 2n };
    expect(rosterPolicyProblem({ kind: "changeThreshold", threshold: 3n }, four)).toBeUndefined();
    expect(rosterPolicyProblem({ kind: "swapOwner", oldOwner: D, newOwner: E }, { ...four, threshold: 3n })).toBeUndefined();
    expect(rosterPolicyProblem({ kind: "removeOwner", owner: D, threshold: 2n }, four)).toBeUndefined();
  });
  test("a reduction below 3 owners, a threshold of N, a threshold of 1 and an operational key as owner are refused", () => {
    expect(rosterPolicyProblem({ kind: "removeOwner", owner: O3, threshold: 1n }, live)).toContain("at least 3 owners");
    expect(rosterPolicyProblem({ kind: "changeThreshold", threshold: 3n }, live)).toContain("threshold 3");
    expect(rosterPolicyProblem({ kind: "changeThreshold", threshold: 1n }, live)).toContain("threshold 1");
    expect(rosterPolicyProblem({ kind: "addOwner", owner: D, threshold: 4n }, live)).toContain("threshold 4"); // 4 of 4
    expect(rosterPolicyProblem({ kind: "swapOwner", oldOwner: O1, newOwner: D }, live, undefined, { EMERGENCY_ADDRESS: D })).toContain("EMERGENCY_ADDRESS");
  });
});

describe("checkRosterChange: in effect, half in effect, rules, policy", () => {
  test("a change already in effect is a rerun: nothing to send", () => {
    expect(checkRosterChange({ kind: "addOwner", owner: O1, threshold: 2n }, live, SAFE)).toBe("in-effect");
    expect(checkRosterChange({ kind: "changeThreshold", threshold: 2n }, live, SAFE)).toBe("in-effect");
    expect(checkRosterChange({ kind: "swapOwner", oldOwner: D, newOwner: O1 }, live, SAFE)).toBe("in-effect");
  });
  test("an owner change in effect with another threshold is refused (the Safe would revert it)", () => {
    expect(code(() => checkRosterChange({ kind: "addOwner", owner: O1, threshold: 3n }, live, SAFE))).toBe("ROSTER_INVALID");
  });
  test("a rule or a policy breach is ROSTER_INVALID; a good change is send", () => {
    expect(code(() => checkRosterChange({ kind: "swapOwner", oldOwner: D, newOwner: E }, live, SAFE))).toBe("ROSTER_INVALID"); // GS205
    expect(code(() => checkRosterChange({ kind: "removeOwner", owner: O1, threshold: 2n }, live, SAFE))).toBe("ROSTER_INVALID");
    expect(checkRosterChange({ kind: "swapOwner", oldOwner: O1, newOwner: D }, live, SAFE)).toBe("send");
  });
  test("the read-back names what is missing", () => {
    expect(rosterChangeEffect({ kind: "swapOwner", oldOwner: O1, newOwner: D }, live).problems[0]).toContain("not in effect");
    expect(rosterChangeEffect({ kind: "removeOwner", owner: O1, threshold: 3n }, live).problems).toEqual([`${O1} is still an owner`, "getThreshold is 2, want 3"]);
  });
});

describe("the chain gate and the CLI flags", () => {
  test("Base mainnet needs a rehearsal deployment; every other chain is open", () => {
    expect(code(() => assertRosterChangeAllowed(MAINNET_CHAIN_ID, undefined, MAINNET_CHAIN_ID))).toBe("CALL_NOT_ALLOWED");
    expect(code(() => assertRosterChangeAllowed(MAINNET_CHAIN_ID, "production", MAINNET_CHAIN_ID))).toBe("CALL_NOT_ALLOWED");
    expect(code(() => assertRosterChangeAllowed(MAINNET_CHAIN_ID, "rehearsal", MAINNET_CHAIN_ID))).toBeUndefined();
    expect(code(() => assertRosterChangeAllowed(TWIN_CHAIN_ID, undefined, MAINNET_CHAIN_ID))).toBeUndefined();
  });
  test("flags parse to a change; a missing or malformed flag is BAD_INPUT", () => {
    expect(rosterChangeFromFlags("swapOwner", { "old-owner": O1.toLowerCase(), "new-owner": D })).toEqual({ kind: "swapOwner", oldOwner: O1, newOwner: D });
    expect(rosterChangeFromFlags("addOwner", { owner: D, threshold: "3" })).toEqual({ kind: "addOwner", owner: D, threshold: 3n });
    expect(code(() => rosterChangeFromFlags("addOwner", { owner: D }))).toBe("BAD_INPUT");
    expect(code(() => rosterChangeFromFlags("changeThreshold", { threshold: "0" }))).toBe("BAD_INPUT");
    expect(code(() => rosterChangeFromFlags("removeOwner", { owner: "0x12", threshold: "2" }))).toBe("BAD_INPUT");
  });
});
