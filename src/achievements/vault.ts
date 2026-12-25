import type { VaultAdapter } from "@tik-choco/mistvault";
import { mergeAchievementSync, parseAchievementSync, type AchievementSyncV1 } from "./history.js";
import type { AchievementStore } from "./store.js";

export const ACHIEVEMENTS_VAULT_SCHEMA = "mistseed-achievements-sync/v1";

/**
 * For `createVault({ adapter, transport })` of `./mistvault`: syncs one app's record between the devices that have the
 * person's vault code. Encrypted, and off until the person turns the vault on.
 */
export function achievementsVaultAdapter(store: AchievementStore): VaultAdapter<AchievementSyncV1> {
  return {
    // Apart from the app's own vault, which usually has the plain app name.
    app: `mistseed-achievements.${store.app}`,
    schema: ACHIEVEMENTS_VAULT_SCHEMA,
    snapshot: () => store.snapshot(),
    parse(value) {
      const state = parseAchievementSync(value);
      if (state?.app !== store.app) throw new Error("Invalid achievement record in the vault");
      return state;
    },
    merge: mergeAchievementSync,
    // Merges with what is stored now, so nothing recorded since the snapshot is lost.
    apply(next) { if (!store.merge(next)) throw new Error("The achievement record could not be saved"); },
    subscribe: cb => store.subscribe(cb),
  };
}
