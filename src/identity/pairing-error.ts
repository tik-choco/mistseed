export type PairingError = "code" | "timeout" | "rejected" | "network" | "failed";
export function pairingError(error: unknown): PairingError {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "INVALID_PAIRING_CODE" ? "code" : code === "PAIRING_TIMEOUT" ? "timeout"
    : code === "PAIRING_REJECTED" || code === "PAIRING_INVALID_GRANT" ? "rejected"
    : code === "JOIN_FAILED" || /network/i.test(String((error as Error | null)?.message ?? "")) ? "network" : "failed";
}
