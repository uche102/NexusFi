/** Normalize EIP-1193 chain IDs without signed 32-bit coercion or base ambiguity. */
export function normalizeChainId(value: unknown): number | undefined {
  try {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
    if (typeof value !== "string" || value.trim() === "") return undefined;
    const raw = value.trim();
    const id = BigInt(raw.toLowerCase().startsWith("0x") ? raw : raw.replace(/^\+/, ""));
    if (id < 0n || id > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
    return Number(id);
  } catch { return undefined; }
}

export const isHardhatChain = (value: unknown) => normalizeChainId(value) === 31337;
export const isChain = (value: unknown, chainId: number) => normalizeChainId(value) === chainId;
