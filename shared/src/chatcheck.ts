// Re-checking a chat message, the way every browser does it: who signed this line, and did that
// key hold the seat it speaks for? The relay answers the same question before it stores a line,
// but the point of signing chat is that nobody has to take the relay's word for it.
//
// Its own file because it needs viem at run time, and the rest of shared/ must stay importable by
// the contract tests with no dependencies at all.
import { recoverTypedDataAddress, type Hex } from "viem";
import { CHAT_CLOCK_SKEW_SECS, CHAT_KEY_TYPES, CHAT_TYPES, chatDomain, type StoredChat } from "./chat.ts";

/**
 * - "ok": signed by the wallet in that seat, or by a chat key that wallet granted for this table.
 * - "bad": the signature doesn't come from that seat. Shown struck through, never as said.
 * - "old": stored before the relay kept nonces, so it can't be re-checked from here.
 */
export type ChatCheck = "ok" | "bad" | "old";

export async function checkChat(m: StoredChat, seatPlayer: string | null, chainId: number, howl: Hex): Promise<ChatCheck> {
  if (m.nonce === null) return "old";
  if (!seatPlayer) return "bad";
  const domain = chatDomain(chainId, howl);
  const who = seatPlayer.toLowerCase();
  try {
    const signer = (
      await recoverTypedDataAddress({
        domain,
        types: CHAT_TYPES,
        primaryType: "Chat",
        message: { table: BigInt(m.tableId), seat: m.seat, sentAt: BigInt(m.sentAt), nonce: BigInt(m.nonce), body: m.body },
        signature: m.signature,
      })
    ).toLowerCase();
    if (signer === who) return "ok";
    const g = m.grant;
    if (!g || g.chatKey.toLowerCase() !== signer || g.player.toLowerCase() !== who) return "bad";
    // A key speaks only while its grant lasts (give or take a laptop clock).
    if (m.sentAt > g.expiresAt + CHAT_CLOCK_SKEW_SECS) return "bad";
    const granter = await recoverTypedDataAddress({
      domain,
      types: CHAT_KEY_TYPES,
      primaryType: "ChatKey",
      message: { table: BigInt(m.tableId), chatKey: g.chatKey, expiresAt: BigInt(g.expiresAt) },
      signature: g.signature,
    });
    return granter.toLowerCase() === who ? "ok" : "bad";
  } catch {
    return "bad";
  }
}
