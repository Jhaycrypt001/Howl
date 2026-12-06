// The sentence a player sees for every way a Howl transaction can fail. Contract errors are
// short names (TableFull); this turns them into plain English. A contract test fails if Howl,
// its libraries or cUSDT can raise an error that has no sentence here.

export const ERROR_SENTENCES = {
  // Howl
  NewTablesArePaused: "New tables are paused for now. Tables already open carry on as normal.",
  BadMoonLength: "A moon must last between 1 and 60 minutes.",
  NoSuchTable: "There's no table with that number.",
  OnlyCusdt: "Stakes can only arrive as cUSDT.",
  TableNotFilling: "This table is no longer open: its game has started or ended.",
  TableFull: "This table is full.",
  AlreadySeated: "You already have a seat at this table.",
  SeatPassRequired: "This table needs a seat pass. Sign in with X to get one.",
  SeatPassExpired: "Your seat pass has expired. Get a fresh one and stake again.",
  SeatPassInvalid: "That seat pass isn't valid for this table and wallet.",
  XAccountAlreadySeated: "That X account already has a seat at this table.",
  NoBotsAtThisTable: "This table doesn't take bots.",
  SeatNotPending: "That seat isn't waiting for its stake to be checked.",
  NotSeated: "You don't have a seat at this table.",
  StakeNotConfirmed: "Your stake is still being checked. Try again in a moment.",
  NotInPlay: "This game isn't being played right now.",
  MoonNotRisen: "Moon 1 hasn't risen yet. Read your card; it rises within a minute of the deal.",
  NightIsOver: "Moon 3 has set. No more accusations.",
  AlreadySealedThisMoon: "You've already sealed an accusation this moon. Wait for the next one.",
  NightNotOver: "Moon 3 hasn't set yet.",
  NotRevealing: "This game's results aren't being revealed right now.",
  NothingToPay: "There's nothing to pay out at this table yet.",
  BadSeatRange: "Seats run from 0 to 14.",
  TooEarlyToCancel: "A table can only be cancelled after it has been open 24 hours without filling.",
  TooEarlyToAbort: "A game can only be aborted 24 hours after Moon 3 sets with no result.",
  NothingToWithdraw: "The house has nothing to withdraw.",
  ZeroAddress: "An address was left empty.",

  // Howl's owner (OpenZeppelin Ownable)
  OwnableUnauthorizedAccount: "Only Howl's owner can do that.",
  OwnableInvalidOwner: "That isn't a valid owner address.",

  // Zama's protocol, raised inside Howl
  InvalidKMSSignatures: "That decryption proof doesn't check out. Fetch a fresh one and try again.",
  SenderNotAllowedToUseHandle: "That encrypted value isn't yours to use.",
  ZamaProtocolUnsupported: "Zama's protocol doesn't run on this network. Switch to Sepolia.",

  // Zama's protocol contracts (see PROTOCOL_ERRORS): decryption proofs
  KMSInvalidSigner: "That decryption proof doesn't check out. Fetch a fresh one and try again.",
  KMSSignatureThresholdNotReached: "That decryption proof doesn't carry enough signatures. Fetch a fresh one.",
  KMSZeroSignature: "That decryption proof is empty. Fetch a fresh one.",
  EmptyDecryptionProof: "That decryption proof is empty. Fetch a fresh one.",
  DeserializingDecryptionProofFail: "That decryption proof is malformed. Fetch a fresh one.",
  // ...encrypted inputs (your stake amount, your accusation)
  InvalidSigner: "Your encrypted input wasn't signed by Zama's coprocessors. Encrypt it again.",
  NotASigner: "Your encrypted input wasn't signed by Zama's coprocessors. Encrypt it again.",
  SignatureThresholdNotReached: "Your encrypted input doesn't carry enough signatures. Encrypt it again.",
  SignaturesVerificationFailed: "Your encrypted input didn't verify. Encrypt it again.",
  ZeroSignature: "Your encrypted input didn't verify. Encrypt it again.",
  EmptyInputProof: "Your encrypted input is missing its proof. Encrypt it again.",
  DeserializingInputProofFail: "Your encrypted input is malformed. Encrypt it again.",
  InvalidInputHandle: "Your encrypted input was made for a different contract or wallet. Encrypt it again.",
  InvalidIndex: "Your encrypted input is malformed. Encrypt it again.",
  InvalidHandleVersion: "Your encrypted input was made with an outdated SDK. Refresh the page and try again.",
  InvalidChainId: "Your encrypted input was made for another network. Switch to Sepolia.",
  ECDSAInvalidSignature: "A signature didn't verify. Try again.",
  ECDSAInvalidSignatureLength: "A signature didn't verify. Try again.",
  ECDSAInvalidSignatureS: "A signature didn't verify. Try again.",
  // ...permissions and limits
  ACLNotAllowed: "Howl isn't allowed to use that encrypted value.",
  SenderNotAllowed: "That wallet isn't allowed to use that encrypted value.",
  SenderDenied: "Zama's protocol has blocked this wallet.",
  HCUTransactionLimitExceeded: "This transaction needs more encrypted computation than one block allows.",
  HCUTransactionDepthLimitExceeded: "This transaction needs more encrypted computation than one block allows.",

  // cUSDT (Zama's confidential USDT, an ERC-7984 wrapper around USDT)
  ERC7984InvalidReceiver: "That address can't receive cUSDT.",
  ERC7984InvalidSender: "That transfer has no sender.",
  ERC7984UnauthorizedCaller: "That wallet isn't allowed to move these funds.",
  ERC7984UnauthorizedSpender: "That wallet isn't allowed to move these funds.",
  ERC7984UnauthorizedUseOfEncryptedAmount: "That encrypted amount isn't yours to spend. Encrypt it again and retry.",
  ERC7984UtilsUnauthorizedUseOfEncryptedAmount: "That encrypted amount isn't yours to spend. Encrypt it again and retry.",
  ERC7984TotalSupplyOverflow: "cUSDT can't hold that much in total.",
  InvalidUnwrapRequest: "That unwrap request doesn't exist or was already finished.",
  SafeERC20FailedOperation: "The USDT transfer failed. Check your USDT balance and approval.",
  SafeCastOverflowedUintDowncast: "That amount is too large.",
} as const satisfies Record<string, string>;

export type HowlErrorName = keyof typeof ERROR_SENTENCES;

/**
 * Errors raised by Zama's own contracts (KMSVerifier, InputVerifier, ACL, FHEVMExecutor, HCULimit)
 * that bubble up through a Howl or cUSDT transaction. They're in no Howl ABI, so a client adds these
 * fragments to its decoder. A test checks each against the protocol's published ABIs.
 */
export const PROTOCOL_ERRORS = [
  "error KMSInvalidSigner(address invalidSigner)",
  "error KMSSignatureThresholdNotReached(uint256 numSignatures)",
  "error KMSZeroSignature()",
  "error EmptyDecryptionProof()",
  "error DeserializingDecryptionProofFail()",
  "error InvalidSigner(address signerRecovered)",
  "error NotASigner()",
  "error SignatureThresholdNotReached(uint256 numSignatures)",
  "error SignaturesVerificationFailed()",
  "error ZeroSignature()",
  "error EmptyInputProof()",
  "error DeserializingInputProofFail()",
  "error InvalidInputHandle()",
  "error InvalidIndex()",
  "error InvalidHandleVersion()",
  "error InvalidChainId()",
  "error ECDSAInvalidSignature()",
  "error ECDSAInvalidSignatureLength(uint256 length)",
  "error ECDSAInvalidSignatureS(bytes32 s)",
  "error ACLNotAllowed(bytes32 handle, address account)",
  "error SenderNotAllowed(address sender)",
  "error SenderDenied(address sender)",
  "error HCUTransactionLimitExceeded()",
  "error HCUTransactionDepthLimitExceeded()",
] as const;

/** What went wrong, in a sentence. `name` is a decoded custom-error name; anything unknown gets a generic line. */
export function sentenceFor(name: string | null | undefined): string {
  if (name && name in ERROR_SENTENCES) return ERROR_SENTENCES[name as HowlErrorName];
  return "The transaction was refused. Nothing moved; try again.";
}
