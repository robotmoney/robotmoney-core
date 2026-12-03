# Contract QA runbook

The rehearsal deploy runbook deploys a contract release on a network, governs it and proves it works. It runs in three environments. The policy is `docs/operations/contract-release-runbooks.md` (4.4, 4.12 and 4.14). The format follows the frontend release runbooks.

## Assurances

A run of a release file is the proof of three things. Each step proves part of one of them, and the `standing` field names the policy section it proves.

| Assurance | What the steps prove |
| --- | --- |
| The code on chain is the tagged build | the release gate (tag, remote, branch, green CI), every implementation's and library's code hash against the build, append-only storage layouts |
| Only the intended parties can change anything | the Safe owners and threshold, the timelock roles and delay, every role holder of every governed contract enumerated from logs, the deployer holding no role, no shares and no agent registration |
| Each governed operation did what the release says, and nothing else | the implementation slots, the migration run once, the roles after it, the state before the operation still readable after it, every operation scheduled, delayed and executed through the timelock (the evidence checks read this from the chain) |
| The governance pipeline works on the new state | a submitter registered, a receipt recorded by it, the receipt applied through the Safe and the timelock, the router weights read back equal to it |
| Users and agents can use it | a deposit and a redeem in each vault and a deposit through the router split by the effective weights, both before and after the router rebalance ("Before and after the rebalance"), an agent consented, deposited through the gateway and revoked, a retired vault refusing a real deposit and paying its holders |
| The safety controls work | pause-all with the emergency key, a redeem while paused, the unpause rounds through the Safe, the unwind and slippage guards set |
| The record is complete, and nothing happened outside it | every step that runs on the target has a result, every transaction a marked sender made during the run is one a step journaled, the sign-off written from the report |

Two rules follow from this:

- **QA runs everything mainnet runs, and more.** A step of the `rehearsal` or `production` target is a step of the same file that the `twin` target ran at the same template. A mainnet rehearsal may send only what a passing Twin run sent (policy 4.14). The Twin adds what only a disposable chain allows (the Twin-only steps).
- **"Complete" is a record, not a claim.** A run is complete when `P10.52-record-signoff` wrote `{runDir}/go/signoff.json`. The report it checks lists every applicable step without a result, every failed step, every vault still paused and every transaction sent outside the journal as an issue. Nothing an operator or an agent says changes that.

## Branches and tags

The release line is the branch `releases-A.B.x` (for example `releases-0.5.x`). Feature PRs never target it. The policy (sections 2, 3 and 4.14) is the rule. In short:

1. QA runs the release file on the `twin` target (the stage host `rm-core-stage-1`) at a clean, pushed commit of `qa/A.B.x-<YYYY-MM-DD>`, cut from the release branch tip. Every patch of the session merges into that QA branch by PR. A pushed QA branch is never rewritten, and it is kept after its squash.
2. When the run passes at a commit, the QA branch is squash-merged onto `releases-A.B.x`. The squash tree equals the passed tree, and the release branch has not moved since the QA branch was cut.
3. The rc tag is cut at the squash commit: `release/vA.B.C-rc.N` (production kind) or `release/vA.B.C-rc.N-rehearsal` (rehearsal kind). It is annotated and pushed.
4. The `rehearsal` and `production` targets run only from that rc tag, with the owner's recorded go. An agent never broadcasts to Base 8453 without it. The version tag `vA.B.C` is cut at the final rc's commit after the postflight is clean (production kind only).

## Files

| File | What it is |
| --- | --- |
| `template.yaml` | Every step a contract release runs, in order. General: no release in it. |
| `releases/<release>.yaml` | A full copy of the template steps, unchanged and in order. Plus only the steps that release adds, each marked `added: <release>`. |
| `gateway.yaml` | The gateway system's own runbook (issue 1892): deploy, verify, an agent deposit through the gateway, evidence. |
| `../../../scripts/runbook/run.ts` | The runner. It runs a release file on a target from the first step that runs there to the last, journals every command and writes every result. |
| `../../../scripts/runbook/validate-contract-qa.ts` | The checker. Run it with no arguments for the template and every release file. |
| `../../../scripts/runbook/qa-assert.ts` | The small assertions a step makes between two commands: share deltas, the router deposit's legs against a weight vector, a split that changed across the rebalance. |
| `../../../scripts/runbook/cast-send.sh` | `cast send` that fails on a mined revert: cast exits 0 when a send with `--gas-limit` is mined with status 0. Every step sends through it. |
| `../../../scripts/runbook/run-record.ts` | Writes the run's own records: the publish go (with the senders' nonces), a later sender's nonce mark, the Twin freeze go, the rollout report and the sign-off. |
| `../../../scripts/runbook/adapter-swap.ts`, `simulate-upgrades.ts`, `flow-params.ts`, `fund-state.ts`, `queue-flow.ts` | The Deploy 4 upgrade checks: the swap adapter deploy and batch (ADR-0019), the migrations simulated before any send, the queue's flowParams, the fund's pre-state and the flow test's queue reads. |
| `../../../scripts/runbook/receipt-payload.ts` | The Twin's receipt payload: the real production envelope with the three-vault vector. On 8453 the operator passes the receipt the canonical route serves. |

A release file also holds its `decisions:` (owner decisions, open or decided), its `recovery:` decision, its `notes:` and its `scope:` (every PR the release ships, each tied to a check or a reason for none).

The next release adds its own file. It never edits the template steps. The validator refuses a release file that drops, edits or reorders a template step.

The template itself can change. When a release is finished, its file pins `templateSha`, the full commit its template steps were copied from. A pinned release is a record. The validator reads `template.yaml` at that commit from git and checks the release add-only against it, never against the current template or the current CLIs. A `templateSha` with no template in git is refused. Only an unpinned release, the one being prepared, must match the current template.

## Next release

0. Land the release's scope on `releases-A.B.x` and cut the QA branch (policy section 2). Do the steps below on the QA branch.
1. Create `releases/<next>.yaml` with no `templateSha`. Copy the current template steps into it, unchanged and in order.
2. Add the steps only that release needs, each marked `added: <next>`, with an id the template lacks.
3. Run `bun scripts/runbook/validate-contract-qa.ts`. The unpinned file is checked against the current template and the current CLIs.
4. Run the release on the QA branch (the `twin` target), then squash and run it from the rc tag (`rehearsal` or `production`, policy section 4.14).
5. After the production run, pin `templateSha` to the commit of the template the steps were copied from (`git log -1 --format=%H -- docs/runbooks/contract-qa/template.yaml`). From then on the validator checks the file add-only against the template at that commit, read from git, and the template is free to change.

## Before and after the rebalance

The router rebalance is the `apply-receipt` govern row: the submission that applies a recorded receipt is the rebalance (`publish-contracts/src/govern.ts`). ADR-0003 routes only new deposits by the new vector and moves no existing funds. So a run proves the vaults and the router on both sides of it (issue 1984). Each flow runs one round before the step that applies the receipt and one after it.

| Flow | Before the rebalance | The rebalance | After the rebalance |
| --- | --- | --- | --- |
| new | P5.05, P5.10, P5.11, P5.13, P5.20, P5.21, P5.23, P5.30, P5.31 (before P5.02 records the receipt) | P5.03 | P6.10 to P6.31, with P6.32 |
| upgrade | P8.25 (funding), P8.40 to P8.48 (before P8.22 records the receipt) | P8.23 | P8.26 to P8.29, P8.49, P8.50, and P8.35 while paused |

- The round before: P5.05 (P8.40) saves the router's effective weights as the pre-rebalance vector, whatever `votedWeightsActive` reads. The runbook never clears a vector to reach a default (issue 1980): on a new deployment the effective vector is the sheet's default, on the live deployment it is the vector in effect. It also refuses a receipt whose vault vector equals it (`qa-assert.ts receipt-changes-split`): such a receipt cannot show the split change. It runs before the receipt is recorded, so it stops the run before anything irreversible. Then one direct deposit into each of rmUSDC, rmPROTO and rmRWA (shares against previewDeposit, measured as the balance after less the balance before), a full redeem of each (rmPROTO by redeemInKind), one router deposit whose RouterDeposit legs are exactly the saved vector's non-zero weights (`qa-assert.ts router-legs`: the vault and weightBps of every leg, shares minted), and a full redeem of the router positions. Every step ends with the deployer holding no shares. Its state is named `pre-*` (`v050-pre-*`), apart from the later round's `preview-*` and `shares-*`.
- The round after: the existing deposits, redeems and router deposit. P6.32 (P8.49) then checks the router deposit's legs against the effective weights now (the receipt's vector, which P5.04 and P8.24 read back) and against the legs of the round before (`qa-assert.ts legs-differ`): the split changed. In the upgrade flow P8.50 redeems the round's positions with deposits open, and P8.35 still redeems the gateway deposits while paused.
- The Twin's receipt payloads (P5.00, P8.19) use USDC 8000, PROTO 1000, RWA 1000: every vault has a weight, so the router deposit after the rebalance has three legs (8,400,000 gas covers 400,000 plus 2,550,000 per leg; the router's own floor is 2,400,000 per leg of the vector, zero-weight legs included, so it is the same before and after). It differs from the vector in effect before the rebalance (the default 9500, 500, 0 on a new deployment), so a Twin run proves a changed split. On 8453 the operator's receipt must also differ from the default vector, or P5.05 (P8.40) stops the run before the receipt is recorded.
- Rerun: the runner skips a step that passed. A deposit step that failed after its send measures the shares of its own send (the balance delta), and a redeem takes the whole balance, so a rerun still checks what it sent.

The validator enforces it: for every flow and target where a step runs the `apply-receipt` row, a step marked `exercises: vault-deposit`, one marked `exercises: router-deposit` and one marked `exercises: redeem` run before the first such step and again after the last one. A step counts only by that field, never by its command alone: the Twin's dirty pre-state deposit (P8.05), the cleanup redeem of the live pre-state (P8.06), the retired-vault redeem (P6.24) and the refused rmAGENT probe (P8.33) send the same calls and prove no round. A step that carries the field must send that call through `scripts/runbook/cast-send.sh`, so the label cannot stand in for the send. Pinned releases (v0.4.0, v0.5.0) are records and are not reopened.

## Targets

The environment is chosen at run time with `--target twin|rehearsal|production`. There are no per-environment files. Only parameters differ. A step that exists for one environment says so with `onlyFor`.

The Twin proves what the release changes, on a fork of Base pinned at a recent block. A Twin step never depends on Base history before the pin, because the fork cannot prove it. Full-history checks (every role grant since deployment, earlier governed operations, old signatures) are proofs of the 8453 run.

## Flows

A release has two flows. The **new** flow deploys the release at new addresses (the template steps). The **upgrade** flow upgrades the live deployment in place (a governed upgrade, policy 4.12 and 4.14: the steps the release adds for it, v0.6.0's phase 8). A step names its flows with `flow:` (absent: `new`). A release names the flows each target runs with `flows:`; absent, every target runs the new flow. A step runs on a target when its `onlyFor` admits the target and its flow is one the release runs there, and every such step must run: the report lists one that did not as an issue.

v0.6.0 runs both flows on the Twin in one run, the upgrade flow on the 8453 rehearsal (the live Deploy 3 record) and the new flow in production. In the upgrade flow the `{v050...}` placeholders name the live deployment: on the Twin the v0.5.0 tag run the flow itself publishes (P8.03), on 8453 the Deploy 3 record. `{v050CoreDir}` is the checkout whose build is the live one (a rebuild elsewhere embeds another path in the metadata and fails the library hash check, issue 1926). Template steps with no `flow` belong to the new flow only: the Twin keys and fork, the sheet merge, the plan and the dry run of a new deployment, the publish and its verifies, the first govern rounds, the template's own receipt and deposit rounds and pause drills, the frozen-counts evidence check. The upgrade flow has its own steps for the same assurances against the live deployment (phase 8): P8.06 reads its pre-state, P8.20 to P8.24 govern a receipt with the round before the rebalance (P8.25, P8.40 to P8.48) ahead of its record and apply, P8.26 to P8.33 and P8.49 and P8.50 deposit and redeem after it, P8.34 to P8.36 drill the pause, P8.37 and P8.38 verify and check the evidence. The steps that do belong to both are marked `flow: ["new", "upgrade"]`.

**The fund flow (Deploy 4).** A third flow, `fund`, is the fund system's own run: the one-vault prototype deployed by `publish-contracts --system fund` beside the vaults and gateway systems (`releases/v0.7.0-onevault.yaml`, a rehearsal on 8453 by owner exception; its hardened successor is `releases/v0.8.0-onevault.yaml`). A release that runs only the fund flow keeps every template step in its file (the add-only rule) and runs none of them. Its steps copy the fund sheet whole (`deployments/base-8453-rehearsal/deploy-4.env`, not a fragment), publish and verify with `--system fund`, and make every governed call a Safe transaction to the fund-system timelock with `publish-contracts/src/safe/cli.ts` (propose, two owner signatures `{ownerSigner}` and `{ownerSigner2}`, the deployer executes). The keeper sends with `{keepercast}`, the emergency key with `{emergencycast}`. A fund step reads only the fund sheet's names and the fund system's manifests; a vaults step never reads them. `--check-sheet` checks a fund sheet (it has a `FUND_TVL_CAP` line) by the shared rules and the fund's own caps, seed, request floor and keeper. The release's `vaults: ["fund"]` makes the report read the fund's `depositsPaused()`; only a release that runs the fund flow may name it. The fund flow applies no `--row apply-receipt`, so the rebalance rule ("Before and after the rebalance") does not bracket its apply step: the fund has no router split to compare.

**The fund flow's hardening (owner, 2026-11-13): release `v0.8.0-onevault`.** The hardened fund system is a minor version bump, `releases/v0.8.0-onevault.yaml` (rc tags `release/v0.8.0-onevault-rc.N-rehearsal`). `releases/v0.7.0-onevault.yaml` stays unchanged as the record of Deploy 4, live on 8453, and still validates. The new file carries the owner decisions D4-10 and D4-11 and the row P2.61. Four rules the validator now holds for a release being prepared, after an external review of the live Deploy 4:

- *Keeper gas.* The live run found the keeper key at 0 ETH because P0.72's balance line only warns. On every target where a step sends with `{keepercast}`, an earlier step on that target must read `cast balance` of `{sheet:KEEPER_ADDRESS}` and refuse below a floor with `qa-assert.ts ge` in the same command, with no `||` fallback and no `gateAbsent` (`keeperGasProblems`). On 8453 that is P3.63, which sends the keeper 0.001 ETH from the deployer and asserts at least 0.0009 ETH; on the Twin P0.71 sets and asserts the balance too. P0.72 stays advisory.
- *Safe-only executes (decision D4-10).* The fund timelock's only executor is its Safe (`contracts/script/FundTimelockPolicy.sol`; the vaults system keeps ADR-0004's open executor). No fund step may call the fund timelock's `execute` or `executeBatch` itself, and every `safe/cli.ts propose --action execute|executeBatch` on `{m:fund-timelock.timelock}` must be signed in the same step by `{ownerSigner}` and `{ownerSigner2}` and executed (`fundExecuteProblems`). P3.62, P6.74, P9.62 and P9.71 do this.
- *Owner key liveness.* Safe owners never send, so a Safe read at nonce 0 can look like dead keys. P2.61, right after the fund verify, runs `publish-contracts/src/ci/owner-liveness.ts`: it reads the prove-control record from `{evidenceDir}/publish-run.json`, reads that transaction back from the chain, and prints for each `SAFE_OWNERS` entry the signature that recovers to it over the Safe transaction hash, failing when any owner has none. Its record is `{evidenceDir}/owner-liveness.json`.
- *The hold (decision D4-11).* Deposit shares are held `FLOW_MIN_HOLD`, 1 hour (3600 s, the contract floor since 2026-11-13). A fund step that claims deposit shares (`deposit(uint256,address)` on the queue) must wait at least the fund sheet's `FLOW_MIN_HOLD` after its settle, or follow a claim step that did (`holdWaitProblems`): P6.62 waits 1 h after P6.61.

The emergency key holds only the pauses (fund `pauseDeposits` and `pauseRebalance`, queue `pauseQueue` and `freezeSettlement`); the fund's `shutdown` and `emergencyUnwind` are the timelock's, so the Safe and the delay.

**Scheduled Safe actions and emergency-key revocation (OPS-03).** Every step that schedules a Safe action (`--action schedule` or `scheduleBatch`) carries two keys. `signersOnCall` names the owners who sign. `executionWindow` says when the action may be executed. The validator refuses a scheduling step without them. A step that revokes `EMERGENCY_ROLE` must do it in ONE `scheduleBatch`. That batch also calls `unpauseDeposits`, `unpauseQueue`, `resumePlan` and `releaseSettlement`, so no pause or freeze outlives the key. A later step runs it with ONE `executeBatch`. There is no `unpauseRebalance`: `resumePlan` is the rebalance lift.

**The in-place upgrades of Deploy 4 (flow `fund-upgrade`).** Each upgrade release upgrades the live Deploy 4 fund system on Base in place. It never deploys new proxies. `fund-upgrade` is a fund-system flow: the validator applies every fund-flow rule to it (`FUND_FLOWS`: keeper gas, Safe-only executes, the hold wait, the fund sheet and manifest names). The runner warps its Twin waits as it does for the fund flow.

- `releases/v0.8.0-onevault-upgrade.yaml` (2026-11-14, done): new fund and queue implementations, `minHold` 3600, and the timelock's executor moved to the Safe alone.
- `releases/v0.9.0-onevault-upgrade.yaml` (current): the Rebalancer, fund and queue upgraded with their one-time `migrateV090` migrations (decision D4-19), and the governed swap adapter proxy (ADR-0019). P1.85 simulates the three migrations from the timelock before anything is scheduled; the verifier (P3.83) is the one check of the migrated values. Its `notes` give the order of the governed operations, what the Twin proves and how to recover.

What every Deploy 4 upgrade shares:

- The live record is read only. `{liveManifestDir}`, `{liveEvidenceDir}` and `{liveSheet}` name it. P0.85 copies it into `{manifestDir}` and `{evidenceDir}`. P9.83 proves it unchanged.
- The live build is rebuilt in a separate checkout, and the new build is `{runDir}/v090` (the `--upgrade-build`). `{d4common}` (v0.8.0) and `{d4live}` (v0.9.0) are `{common}` with the live build's `--core-dir` and `--core-sha`.
- The governed operations are scheduled in one timelock window and chained by predecessor, so they execute in order (v0.9.0: Rebalancer, fund, queue, adapter batch). Every execute goes through the Safe.
- `publish-contracts/src/fund-upgrade-record.ts upgrade` re-records each executed proxy upgrade in the run's copies. `publish-contracts/src/ci/fund-claims.ts` proves the claims settled before the upgrade keep their `unlockAt`.
- v0.9.0 step P6.87 claims the deployer's Deploy 4 deposit claims whose hold has ended, before the flow test claims its own (decision D4-18): the queue delivers oldest first.
- The Twin fork runs on the stage host. P0.84 starts it and tunnels it to `{tunnelPort}`. P10.84 stops it. Foundry is 1.8.5 on both hosts.
- The Twin proves only what the upgrade changes. No Twin step may depend on Base history before the fork pin: on 918453 the fund verifier's role scan checks the holders now plus the grants after the pin. The 8453 run keeps every full-history check.
- The long checks are scripts with bun tests: `scripts/runbook/adapter-swap.ts` (deploy, plan, pending, check), `scripts/runbook/simulate-upgrades.ts` (the migrations simulated from the timelock), `scripts/runbook/flow-params.ts` (snapshot, sync-sheet, resubmit), `scripts/runbook/fund-state.ts` (proxies, timelock, counters, pool-depth, sheet-defaults) and `scripts/runbook/queue-flow.ts`. The migration calldata comes from the tooling's encoder, `publish-contracts/src/fund-migrations.ts data`.

**The Safe roster rehearsal of Deploy 4 (flow `fund-roster`).** `releases/v0.10.1-onevault-safe-roster.yaml` (owner decision D11-1, 2026-12-02) rehearses every Safe roster change on the live Deploy 4 Safe and puts it back. No contract changes. The live Safe starts at 2 of 3 (owners A, B, C). The run makes two new owner keystores, `SAFE_OWNER_D` and `SAFE_OWNER_E` (P0.69 on the Twin, P0.70 on 8453). Then: add D (2 of 4, P2.60), raise the threshold (3 of 4, P2.61), rotate D to E with `swapOwner` (D signs its own rotation, P2.62), show D refused and lower the threshold (E signs, P2.63), remove E (2 of 3, P2.64). P3.60 shows the roster policy refuse a reduction below 3 owners, a threshold of N and a threshold of 1 with nothing sent. P3.61 reads the end state: the sheet's roster, neither D nor E an owner, no module or guard, the live record unchanged. Owners A, B and C are never rotated (decision D11-2).

- D and E are kept (owner, 2026-12-03). On 8453 they are made in `{ownerKeyDir}`, the owner key folder beside A, B and C on the operator machine, under the passphrase typed at the hidden `Keystore passphrase:` prompt: no passphrase file is written for them. They stay there after the run for key management, and P0.71 writes their public addresses to `{evidenceDir}/new-owner-keys.json`. A pair already in `{ownerKeyDir}` is reused; one without the other stops the run; a key is never overwritten. On the Twin `{ownerKeyDir}` is `{runDir}/roster-keys` under the passphrase file `{runDir}/roster-keys.pass`.
- Each change is one `publish-contracts/src/safe/cli.ts propose --action addOwner|removeOwner|swapOwner|changeThreshold`, signed and executed in the same step, then read back with `safe/cli.ts roster --expect-owners --expect-threshold`. Every roster call carries `--deployment-kind {deploymentKind}`: the Safe CLI refuses a roster change on 8453 outside a rehearsal.
- `{newOwnerSignerD}` and `{newOwnerSignerE}` are the signer specs `keystore:{ownerKeyDir}/SAFE_OWNER_D` and `SAFE_OWNER_E`, with `:{runDir}/roster-keys.pass` appended on the Twin only. P0.71 checks they name those keystores.
- The validator's `rosterFlowProblems` holds for any release that changes the roster: each proposed change executes in its step, its propose, signs and execute carry the rehearsal kind, a roster read follows its execute, and the last roster read expects `{sheet:SAFE_OWNERS}` and `{sheet:SAFE_THRESHOLD}`, so the run cannot end with D or E an owner.

**The fund on the Twin: the clock and the feeds.** The fund's assets and its queue read real Chainlink feeds on Base: ETH / USD `0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70` (maxFeedAge 1,500 s), cbBTC / USD `0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D` and USDC / USD `0x7e860098F58bBFC8648a4311b374B1D669a2bc6B` (86,700 s each), and the sequencer uptime feed `0xBCF85224fc0756B9Fa45aA7892530B47e10b6433` (`contracts/script/FundSystemBase.sol`). The Twin fork is pinned (`scripts/devnet/twin-fork.ts`: `--pin-block auto` is Base's head minus two blocks, then `anvil --fork-block-number`, mining on each transaction, no block time). It never follows the live chain: every feed serves the round it held at the pin. Its clock does move: anvil stamps each new block with the pin's time plus the wall time since it started, and every warp adds to it. An idle anvil mines no block, so a call simulated after a wall wait still sees the last block's time. So on the Twin a feed goes stale at its pre-pin `updatedAt` plus its maxFeedAge (ETH / USD 300 to 1,500 s after the pin, cbBTC / USD and USDC / USD within a day), and the release's timed rows need the Twin feed step (decision D4-9, owner 2026-11-13):

- The fork starts late (P0.65 runs right before P0.71), and P0.71 reads the feeds (`publish-contracts/src/ci/twin-feeds.ts check`, read only): each must stay fresh 600 s more, the time the publish needs to reach its fund stage. A feed too close to its age fails P0.71: stop the fork on the host and invoke the run again.
- P6.59 (Twin only) records the fund's own refusal once ETH / USD is past its stale point (`twin-feeds.ts probe`): `totalAssets()` reverts `FeedUnhealthy(2, Stale)` and the queue's `quoteDeposit` `SettleBlocked(Feed, 2, Stale)`, WETH being asset 2.
- The Twin feed step, `twin-feeds.ts refresh` (P6.80, P6.82, P6.84, P6.86; with `--advance-to` in P6.81 and P6.83, which first move the clock to the epoch's `settleableAt`): each basket and peg feed gets one new round on its real aggregator, behind its real proxy, that restates the answer the feed reported at the pin block. It writes two slots per aggregator, `s_transmissions[latest + 1]` (the pin round's answer bits, the timestamps at the Twin clock, the pin round's observation gap kept) and the round id in `s_hotVars`. The layouts are those of the aggregators at the pin: `AccessControlledOCR2Aggregator 1.0.0` (cbBTC / USD, USDC / USD: HotVars slot 11, transmissions slot 12) and `DualAggregator 1.0.0` (ETH / USD: slots 13 and 17, `s_cutoffTime` at 18; the fund's proxy is its secondary proxy, which serves a round only once `recordedTimestamp + s_cutoffTime < block.timestamp`, so the ETH round is stamped 31 s back). Each layout is proved on the pin round before a write, and the proxy must read the new round back, else the slots are restored. A round after the pin with any other answer is refused. The sequencer feed is read, never written. Every call appends its record to `{runDir}/twin/feed-refresh.jsonl`. It refuses any chain but 918453 and an RPC that is not an anvil fork. The price never changes because the pools stay at the pin: a replay of the real later rounds would move the feeds away from the frozen pools (more than the 90 bps of check 4 within 7 h for 72% of pins, the release's decision D4-9).
- The Twin clock moves instead of waiting: P6.81 and P6.83 move it to the epoch's `settleableAt`; the runner (`scripts/runbook/run.ts`) passes a `notBefore` of hours (P6.62's 1 h hold, decision D4-11) and a fund-flow timelock wait by one journaled warp of the remaining seconds (at least 1 s, so the head carries the clock); and `twin-feeds.ts keep --every 30 --speed 96` (P6.85 to P6.86) restates the feeds every 30 s of wall time while it moves the clock 96 times as fast, so P6.76's 1,800 s sleeps are 48 h of Twin time each. The Twin therefore sends fewer keeper steps than 8453 and never sees a moving price; it does send every transaction of the 8453 run. A heartbeat beat can move the clock between cast's gas estimate and the mined block, so the Twin config gives `{keepercast}` `--gas-estimate-multiplier 130` beside the keeper's keystore and passphrase file.

**The fund Twin pair.** Two clean runs of `publish-contracts/src/ci/twin-publish-fund.ts` at one sha on the stage host, each on its own fork at a fresh pin, are the fund's Twin pair, as two clean runs of the Twin jobs on `rm-core-stage-1` are the vaults' (`docs/operations/contract-release-runbooks.md`). One run: the committed fund sheet with throwaway keys and a throwaway keeper over it (P0.66, P0.68), gas and USDC on the fork, the feed check, `publish --system fund`, a fund `counts.json` (`rehearsal-counts.ts build --system fund`: the fund's stage counts only, named `system: "fund"`, so it never reads as the vaults system's; the frozen file of the sha holds both systems' keys), `verify --system fund`, the stale-feed probe, the Twin feed step and a `totalAssets()` read after it, the fund's own markers (`fund-feeds`, `fund-run`, `fund-feed-stale-refusal`, `fund-feed-refresh`, which no vaults requirement accepts) and last `twin-qa-fund.json` (`kind: "twin-qa-run"`, `system: "fund"`, the sha, `conclusion: "success"`), which a failed run never writes. The deployer is fresh, so the counts freeze by `freeze-counts.ts --counts` (`REHEARSAL_IN=true` exercises a non-fresh deployer, as the Deploy 3 key is on 8453, and records the start nonce). Run it on the stage host from a clean checkout of the QA sha, with Foundry 1.8.5 and the host's own Base upstream; port 8549 must be free:

```
ssh rm-core-stage-1
set -euo pipefail; export PATH=$HOME/.foundry/bin:$PATH
SHA=<the QA commit>; CORE=$HOME/tmp/twin-qa-fund/core; RUNS=$HOME/tmp/twin-qa-fund/pair-$SHA
cd $CORE && git fetch -q origin && git checkout -q --detach $SHA && git submodule update -q --init --recursive
test -z "$(git status --porcelain)" && test "$(git rev-parse HEAD)" = $SHA && forge --version | grep -q 'Version: 1.8.5'
bun install --frozen-lockfile --cwd publish-contracts && forge build
for run in 1 2; do
  d=$RUNS/run$run; mkdir -p $d; : > $d/env
  bun scripts/devnet/twin-fork.ts start --port 8549 --state-dir $d/twin --pin-file $d/pin.json
  RPC_URL=http://127.0.0.1:8549 GITHUB_WORKSPACE=$CORE GITHUB_ENV=$d/env PIN_BLOCK_IN=$(jq -r .block $d/pin.json) \
    bun publish-contracts/src/ci/twin-publish-fund.ts | tee $d/twin-publish-fund.log
  set -a; . $d/env; set +a
  bun publish-contracts/src/ci/twin-markers.ts check --log $d/twin-publish-fund.log --require fundFeeds,fundRun,fundFeedStaleRefusal,fundFeedRefresh
  bun publish-contracts/src/ci/rehearsal-counts.ts check --file $TWIN_COUNTS_JSON
  bun scripts/stage/twin-run-report.ts --system fund --manifest-dir $TWIN_MANIFEST_DIR --run-manifest $TWIN_RUN_DIR/evidence/publish-run.json --labels $TWIN_VERIFY_LABELS_FUND
  jq -e --arg s $SHA '.kind == "twin-qa-run" and .system == "fund" and .deploySha == $s and .conclusion == "success"' $TWIN_QA_RECORD
  cp $TWIN_QA_RECORD $d/ && jq '. + {rehearsal: {conclusion: "success"}}' $TWIN_COUNTS_JSON > $d/counts-green.json
  bun scripts/devnet/twin-fork.ts stop --port 8549 --state-dir $d/twin
done
bun publish-contracts/src/ci/rehearsal-counts.ts pair --a $RUNS/run1/counts-green.json --b $RUNS/run2/counts-green.json
```

Any command that exits non-zero stops the pair (`set -e`, `pipefail`); a failed run is redone from a new fork, never resumed. `counts-green.json` is written only after every check of its run passed, as the CI job writes its conclusion. The pair passes when the last line prints `twin pair ok: fund system`. Keep `$RUNS`: the two `twin-qa-fund.json` records and logs are the evidence, and `run1/counts-green.json` is what `freeze-counts.ts --counts` freezes for the sha.

**What these records cannot do.** They stop an honest run that skips, forgets or sends outside the runbook, and a hand-edited report (the sign-off computes the report again). They cannot stop someone who holds the keys and the run directory from forging a result file, a `done-*` marker or a journal line: a sign-off is evidence the run produced, not an authority. The sender nonce check covers the deployer and the emergency key, not the Safe owners' keys. The report redacts every URL in a journal line, because it is published and a cast error can print the keyed RPC URL; the journal itself stays in the run directory outside the repo.

On a deployment that is already upgraded, P8.07 (which runs on every invocation and only reads) writes a `done-*` marker for each governed operation the chain and the run manifest show executed; the operation's steps are then skipped by their own `gateAbsent`, the report lists the skips, and every later step still runs.

No step clears the router's voted vector (`govern --row clear-voted-weights`, or a direct `clearVotedWeights()` call): the owner decided the runbook never does (issue 1980), because a rerun or a resume cleared the vector the flow had applied itself. The validator refuses such a step in the template and in the release being prepared. The router deposit after the rebalance (P8.29) first reads `votedWeightsActive` true and the effective weights equal to the receipt's, so a lost vector fails the run instead of routing on the default.

| Target | Chain | RPC variable | Starting sheet |
| --- | --- | --- | --- |
| `twin` | 918453 | `TWIN_RPC_URL` | `deployments/twin-918453/stage-sheet.env` |
| `rehearsal` | 8453 | `BASE_RPC_URL` | `deployments/base-8453-rehearsal/stage-sheet.example.env` |
| `production` | 8453 | `BASE_RPC_URL` | the reviewed, frozen sheet the operator names |

The RPC URL itself is never written down.

## Hosts

Every step names its `host`. There are two.

| Host | What it is | What runs there |
| --- | --- | --- |
| `control` | The operator machine. It holds the keys. | The runbook driver and every signing command (`publish-contracts`, `cast send`, `rmpc`). |
| `stage` | The stage host, `rm-core-stage-1`, reached with the ssh config alias. | Every chain and service of a rehearsal: the Twin fork, the stage stack, the dapp. |

- The Twin fork steps (P0.12, and in v0.6.0 P8.02) run on the stage host from the yaml itself, as `ssh` commands: the host checkout `{stageCore}` is fetched and checked out at `{coreSha}` (clean tree, submodules updated), the port is checked free on the host (8545, and 8547 for the second fork; a listener with no `anvil.json` of this run is a foreign anvil and the step exits 70: stop it, do not edit the port), the fork is started and waited ready with the host's Foundry 1.8.5 at `$HOME/.foundry/bin`, an ssh control-socket tunnel (`ssh -f -N -M -S {runDir}/tunnel-<port>.sock -L {tunnelPort}:127.0.0.1:8545`) brings it to a local port, and `anvil.json` is copied back to `{runDir}/twin/anvil.json` with `scp`, because the step's receipt check reads it on this machine. These two steps are marked `refresh`: on every invocation they find the fork already running (its `anvil.json` is there and the port answers) and reopen the tunnel if it died (a stale control socket left by a dead master is removed first, so the teardown's `ssh -O exit` always reaches the live master). The teardowns (P10.07, and P10.06 for the upgrade flow's fork, which runs after the sign-off because the report and the sign-off read that fork) close the tunnel with `ssh -O exit` and stop the fork on the host. The validator refuses a step that runs `twin-fork.ts` or `anvil` as a command of this machine.
- The runner config gives the host scalars: `{stageHost}` (the ssh config alias, `rm-core-stage-1`), `{stageCore}` (the core checkout on the host, relative to its home, for example `tmp/twin-qa-v060/core`), `{stageDir}` (this run's state dir on the host, relative to its home, for example `tmp/twin-qa-v060-9/host-run1`: one per run, never shared), and `{tunnelPort}` and `{tunnelPort2}` (the local ends of the two tunnels, which `{rpcUrl}` and `{v050RpcUrl}` point at). The control socket path is `{runDir}/tunnel-<port>.sock`: keep the run directory path short: ssh adds a 17-character suffix while it creates the socket and a unix socket path holds 107 bytes, so `{runDir}/tunnel-8545.sock` must be 90 characters or fewer (the runner refuses a longer one on the twin target). The upstream Base endpoint the fork uses is the host's own configuration: no keyed RPC URL is sent to the host.
- The v0.6.0 release adds a second Twin fork for its phase 8 (issue 1927, runbook 4.15 rehearsed from a real v0.5.0 deployment): P8.00 checks that forge, cast and anvil are Foundry 1.8.5 on both hosts (on the stage host it calls `$HOME/.foundry/bin/<tool>` by path, since a non-interactive ssh shell has no Foundry on PATH: install 1.8.5 there with `foundryup -i v1.8.5` before the run). P8.02 starts that fork with `--pin-block 52881000`. The upstream the host forks from must serve archive state at Base block 52881000: a node that has pruned it cannot fork there, and a later pin fails the v0.5.0 agent stage. The pin is fixed because the live RM V4 pool the v0.5.0 rmAGENT holds was drained at Base block 52881518. P8.01 checks out `release/v0.5.0-rehearsal` at `{runDir}/v050` (outside the core checkout, so the core checkout stays clean), P8.03 publishes it with that tag's own `publish-contracts/src/ci/twin-publish.ts` and links its run directory to `{runDir}/v050-run`, and the 4.15 commands run with `{v050common}` (on the Twin `--core-dir {v050CoreDir}` is `{runDir}/v050`, and the tag's sha). P8.08 checks out the qa commit a second time at `{runDir}/v060` and runs `forge build --root {runDir}/v060 --out {runDir}/v060/out` there, and P8.10 to P8.13 pass `--upgrade-build {runDir}/v060`. P8.08 fills the submodules with `scripts/runbook/upgrade-submodules.sh`, which clones each one (nested ones included) from the main checkout's own submodule repository, so no library already present is fetched from the network; it falls back to the `.gitmodules` URL with `--reference` only for a commit the main checkout lacks. P8.08's `gateAbsent` lists the `done-*` markers of every step that reads `{runDir}/v060`, so on an upgraded deployment, where P8.10 to P8.13 are all skipped, it is skipped too (issue 1996); the validator refuses a build step whose gate misses or adds a reader's marker. A plain `forge build` in the main checkout would replace its library-linked `out/`, which P9.05 and every later verify read (issue 1929). The validator refuses a forge build, script, clean or test after P1.02-publish unless it names `--root` and `--out` under `{runDir}`. P10.06 removes both checkouts.
- No rehearsal chain runs on the operator machine. That covers the Twin fork, any anvil and any fork of Base. A Twin run starts its fork on the stage host (P0.12 runs there over ssh).
- The operator machine drives the whole run over ssh. A `control` step on the Twin target reaches the stage fork through an ssh tunnel (`ssh -N -L <port>:127.0.0.1:<port> rm-core-stage-1`), and `{rpcUrl}` is the local end of that tunnel.
- Keys, passphrase files and keyed RPC URLs never leave the operator machine. Nothing on the stage host signs (`docs/development/stage-deployment.md`).
- A mainnet run (`rehearsal` or `production`) sends from the operator machine to `BASE_RPC_URL`.

## Placeholders

`{name}` is resolved at run time from the target, the sheet or the run. `{sheet:NAME}` reads a sheet line. `{m:file.key}` reads a deployment manifest. `{state:name}` reads a file an earlier step wrote under `{runDir}/state/`. `{journal:id}` reads an earlier step's journaled output.

`{v050Sheet}`, `{v050CoreDir}`, `{v050CountsDir}`, `{v050EvidenceDir}`, `{v050ManifestDir}` and `{v050RpcUrl}` name the live deployment of the upgrade flow ("Flows"). `{v050Signer}` is its deployer's signer spec, `{v050OwnerSigner}` one of its Safe owners' specs, `{v050EmergencySigner}` its emergency key's spec, `{v050DeployerKeystore}` and `{v050CastFlagsInline}` its deployer keystore for `cast send`. On the Twin they point into `{runDir}/v050-run` (the tag run of P8.03) and the signer lists are empty, because that run's keystores sign by default.

`{manifestDir}` is `deployments/qa-runs/<run name>` in the core checkout. Forge may write manifests only under `./deployments` or `/tmp` (`fs_permissions` in `foundry.toml`). Git ignores `deployments/qa-runs/`, so verify (P2.01), which refuses a checkout with untracked files, still passes. Any other folder under `deployments/` fails P2.01, and a folder outside the checkout fails publish (P1.02). The dry run (P0.21) writes to `{runDir}/manifests-dry`, which P0.57 links to `{manifestDir}-dry` for the same reason.

`{gateSha}` is the sha whose tag, green CI and frozen counts gate the run (P0.20, P10.01). It is `{coreSha}`, except on a rehearsal that continues at a tool-only commit (`publish-contracts/src/tooling-sha.ts`): there it is the sha the deployment started at, the `coreSha` of `{evidenceDir}/publish-run.json`, as the publish CLI's own release gate does (owner decision 2026-10-19). A production run is always gated at its own sha.

`{releaseTag}` is the release candidate tag at `{gateSha}`. On the twin target the runner uses the QA branch name as the tag name (for example `qa/0.6.x-2026-10-23`), an annotated tag of the sheet's kind at `{gateSha}`, the tip of that QA branch. On a rehearsal or production run it is the tag at `{gateSha}`, the squash commit on the release branch (`release/<version>-rc.N-rehearsal` on a rehearsal, `release/<version>-rc.N` on a production run): the release gate (P0.20) needs an annotated tag of the sheet's kind at that sha, nothing more. The record tag `release/<version>-rehearsal` is cut once, at the sha the deployment's run manifest names, and never moved (policy `docs/operations/contract-release-runbooks.md`, version tags).

Placeholders the runner or operator supplies:

- `{owners}` expands to `--owner-signer {ownerSigner}`: one owner signer spec for the Safe owner set. On the Twin target the default throwaway keystores of P0.13 apply, so give none or one per sheet owner.
- `{emergency}` expands to `--emergency-signer {emergencySigner}`: the key that holds `EMERGENCY_ROLE`, used by `pause-all` and nothing else.
- `{releaseTag}` is defined above: the annotated rc tag at `{gateSha}` that the release gate (P0.20) reads.
- `{ownerSignerCount}` is the number of owner signer specs the operator passes to `{owners}`, and P0.17 hands it to `--owner-signers`. It is `0` on the Twin target (the default keystores sign) and equals the number of `SAFE_OWNERS` on a `rehearsal` or `production` run.
- `{receiptFile}` is the consensus receipt payload the run records and applies. On the Twin, `P5.00-receipt-payload` (and `P8.19` in the upgrade flow) writes it: the real production envelope with the three-vault vector. On 8453 the operator passes the latest receipt the canonical route serves; `apply-receipt` refuses one that weights `agent_tokens` (ADR-0017) and the run stops there, so the committee issues a receipt the router can take.
- `{receiptUri}` is the URI recorded on chain with the consensus receipt (`record-receipt --payload-uri`). It points at the stored receipt payload that `{receiptFile}` holds and is not a secret. The operator or runner supplies it.
- `{cast}` expands to `--keystore {deployerKeystore}`: the flags that `scripts/runbook/cast-send.sh` forwards to `cast send`. It is the deployer keystore only. The passphrase comes from the 0600 file of P0.13 and never appears on the command line.

A whole-element list placeholder expands to several argv elements: `{common}`, `{gcommon}`, `{v050common}`, `{owners}`, `{v050owners}`, `{gate}`, `{wait}`, `{emergency}`, `{v050emergency}`, `{cast}`, `{v050cast}`, `{keepercast}`, `{emergencycast}`, `{safefee}`, `{d4common}`, `{d4live}`. The definitions are `LIST_PLACEHOLDERS` in the validator. The scalar names are `SCALARS` in the same file. The runner's config may give a list its value for the target (`lists`): `{owners}`, `{v050owners}`, `{emergency}` and `{v050emergency}` are empty on the Twin, and on 8453 `{v050common}` is the README definition plus one `--owner-signer` per live Safe owner, because the upgrade flow's commands take no separate owner list. `{safefee}` without its own config list is the `--priority-gas-price` and `--gas-price` pairs of the target's `{cast}` list, so every `safe/cli.ts execute` pays the fee level of the cast deploys.

## Target

The target deployment has three vaults: rmUSDC, rmPROTO and rmRWA (ADR-0017). A new release record has no `agent` or `recorder` stage. The v0.4.0 and v0.5.0 records are released and keep their rmAGENT steps.

## Run it

One command runs a release on a target, from the first step that runs there to the last:

```
bun scripts/runbook/run.ts --release v0.6.0 --target twin --config ~/tmp/<run>/config.json
```

The config is a JSON file outside the repo, `{"scalars": {...}, "lists": {...}}`: every scalar placeholder above, and a list placeholder's value for the target where it differs from the definition. A keystore spec in it is a path; the passphrase is typed at the CLI's own prompt on the terminal the runner runs in (8453 refuses passphrase files), and never written anywhere. The runner refuses to start on a runbook the validator rejects, or on a target the release does not run.

For every step that runs on the target the runner, in order: skips a step whose result is already `pass` unless it is marked `refresh` (so the same command continues a run after a failure; P0.12, P8.02 and P8.07 refresh, because they reopen the tunnel or re-read the chain, and P8.06, which redeems and revokes, runs once); adds `--resume` to a `publish` that failed on the earlier invocation (the CLI refuses a rerun without it); writes `skip <reason>` for a step whose `gateAbsent` file exists (or, for a list of files, all of them exist) or whose `sheetIs` line differs; refuses a `go` step whose record is missing; waits out `notBefore` itself (the earlier step's result time plus its hours, the sheet's `TIMELOCK_MIN_DELAY` for `timelockDelay`); runs each command from the checkout root with the step's env, stdin on the terminal, stdout appended to `{runDir}/journal/<id>.out` and stderr to `<id>.err` (both also shown); requires the exit code to be one of `expectExit` and every required receipt to exist; writes `pass` or `fail exit <n>` to `{runDir}/journal/<id>.result`, and stops on a failure. There is no option to skip a step. `--from` and `--to` bound a continuation only: a step without a result stays an issue in the report, so a bounded run cannot sign off. `--dry-run` prints the resolved commands and writes nothing.

The record of the run is written by the run: `P1.50-record-go` records the sha, target, sheet hash and the deployer's and emergency key's nonces; `P10.51-write-rollout-report` (and v0.6.0's P10.53) writes `rollout-report.md` with every step's journal and result, every evidence file's sha256, and as issues every failed step, every applicable step with no result, every vault still paused and every transaction a marked sender made that no step journaled; `P10.52-record-signoff` writes `go/signoff.json` only when the report lists no issue and matches the go. That file is what "the run is complete" means. An operator or an agent reports the run by quoting it, and reports nothing as done that it does not show.

Check before any run:

```
bun scripts/runbook/validate-contract-qa.ts
bun scripts/runbook/validate-contract-qa.ts --release v0.6.0 --target twin --runnable
bun scripts/runbook/validate-contract-qa.ts --check-sheet <sheet.env> --target twin
bun scripts/runbook/run.ts --release v0.6.0 --target twin --config <config.json> --dry-run
```

A `production` run is refused while any owner decision is open or `productionReady` is `false`. Only the owner sets those.

## Rules

- Steps run in phase order, 0 to 10.
- An irreversible step carries `notBefore`, `onlyFor` or `go`.
- A step reads only state an earlier step (or the step itself) writes.
- No step waits on a file a person makes at run time. A record a step checks is written by an earlier step, or committed and reviewed (the Deploy 3 sheet fragment, `deployments/base-8453-rehearsal/deploy-3.env`).
- No secret and no keyed RPC URL appears in any file here.
- Core never imports devops. A step calls the documented `publish-contracts` CLI only.
- A step is a short call to a tested script. A check longer than a line or two belongs in `scripts/runbook/` with a bun test, not inline bash.
- Notes and descriptions say what the run does and why, in its current form. History belongs in git and the pinned records.
- Every flow that applies a receipt deposits into each vault, deposits through the router and redeems both before and after it ("Before and after the rebalance").

The tests are `scripts/runbook/*.test.ts`: run `bun test scripts/runbook`. CI runs the files `suite-13-doc-checks.yml` lists.
