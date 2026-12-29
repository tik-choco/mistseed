# Shared media API: acceptance conditions (candidate)

Status on 2026-12-29: **P1 strategy candidate, not adopted and not scheduled**. This page records what to require if apps
are to share one media API from mistseed or mistlib. Nothing was implemented or run for it.

## Conditions

Judge and report each one separately. All three must pass; an overall `ok: true`, or a pass of the other two, does not
make up for one that fails or was not run.

| | Condition | Fails when |
| --- | --- | --- |
| A | **Muted means silent for later arrivals.** While a microphone is muted, someone who connects after the mute hears nothing until it is unmuted, and then hears it | Any sound arrives while muted, or none after unmuting |
| B | **No sound is left after leaving.** When someone leaves the room or closes the page, the others have no playing sound, audio element or link of that person left | Any of these remains |
| C | **After recovery, the display matches the sound.** Once a lost connection is back, or someone has entered the room again, "active" on the speaker's page means heard and "muted" means silent, for those who reconnected and for those who connect afterwards | Display and sound differ in either state |

Sound is measured at the receiver. The display, or the track's `enabled`, is not evidence of it. A fault that is known
still fails its condition: it is not moved to a separate list that leaves the result unchanged.

## What is known so far

Both records use separate Chromium processes, stand-in relays and fake microphones.

| | tc-vrsns `270aa8a` ([record](../interop/tc-vrsns/README.md)) | tc-vrsns `8f042f2` (the app's own `docs/browser-check/`) |
| --- | --- | --- |
| Overall | `ok: true`, with two mute faults listed apart under `defects` | 6 of 6 scenarios; freezes of 30 s: 10 of 10 recovered; freezes right after capture: 6 of 6, the capture having ended in 5 |
| A | **Fails**: heard while the page shows "Voice: Muted" | Passes when the other player reloads |
| B | Passes when the page is closed | Passes when the page is closed and when the room is changed |
| C | **Fails**: unmuted after entering again, the page shows "Voice: Active" and the next to connect hears nothing. Not run after a freeze | **Partly shown**: that case now passes. After a freeze only "active" is checked. Muting while waiting to enter the room again passes, but no freeze starts or ends muted |

- Both commits install mistlib 0.8.0-beta.6. `8f042f2` passes with workarounds in the app (it registers the track again at
  each mute, and enters the room again when left alone), so it does not show that mistlib or a shared API meets the conditions.
- The published mistseed 0.4.4 also installs beta.6. The source here pins beta.10, where neither fault appeared in an
  unrecorded trial. The recovery failures did also appear with beta.10, so raising the version is not enough for C.
- `8f042f2` has no CI run: the repository has no workflow. The record names the Git tree of `vrsns/`, which is that of `8f042f2`.
- Not covered: real microphones, public relays and NAT traversal, three or more people, browsers other than Chromium, and
  what is deployed. The fault reported for the older `main` was seen in a local build, not on a public page.

## Before adopting

- The hold on recovery tests for lack of resources stays. This page is no reason to run them. If they are resumed by a
  separate decision, keep the app's limit of two pairs of browsers at a time.
- Run A, B and C against the shared API itself, without the app's workarounds, and add to C a freeze that is muted.
- State what stays uncovered from the list above next to the results.
