export const MIST_INVITE_SALT = "tik-choco-v1";
export const MIST_INVITE_CODE = "tik-choco-public-v1";

export type MistSignalingConfig = {
  signaling: {
    mode: "nostr_auto";
    nostr: {
      relays: string[];
      discoveryKind: number;
      messageKind: number;
      ttlSeconds: number;
      inviteSalt: string;
      inviteCode: string;
    };
  };
};

/** Family discovery namespace; the invite pair is public, not a credential. `nostr_auto` tries loopback relays before the fetched list and meets `nostr` peers on the same relays. */
export function mistSignalingConfig(): MistSignalingConfig {
  return {
    signaling: {
      mode: "nostr_auto",
      nostr: {
        relays: [],
        discoveryKind: 25049,
        messageKind: 25050,
        ttlSeconds: 600,
        inviteSalt: MIST_INVITE_SALT,
        inviteCode: MIST_INVITE_CODE,
      },
    },
  };
}
