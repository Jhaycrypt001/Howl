// Written by contracts/scripts/deploy.ts from the compiled contracts. Never edit by hand.
// Howl's full ABI at its address: Howl, the reads its fallback serves (HowlViews), the errors and
// events of its libraries, and the Zama protocol errors that can bubble up through it.

export const howlAbi = [
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "token_",
        "type": "address"
      },
      {
        "internalType": "address",
        "name": "passSigner_",
        "type": "address"
      },
      {
        "internalType": "address",
        "name": "views_",
        "type": "address"
      },
      {
        "internalType": "address",
        "name": "owner_",
        "type": "address"
      }
    ],
    "stateMutability": "nonpayable",
    "type": "constructor"
  },
  {
    "inputs": [],
    "name": "AlreadySealedThisMoon",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "AlreadySeated",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "BadMoonLength",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "BadSeatRange",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "MoonNotRisen",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NewTablesArePaused",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NightIsOver",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NightNotOver",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NoBotsAtThisTable",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NoSuchTable",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotInPlay",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotRevealing",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NotSeated",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NothingToPay",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "NothingToWithdraw",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "OnlyCusdt",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "owner",
        "type": "address"
      }
    ],
    "name": "OwnableInvalidOwner",
    "type": "error"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "account",
        "type": "address"
      }
    ],
    "name": "OwnableUnauthorizedAccount",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "SeatNotPending",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "SeatPassExpired",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "SeatPassInvalid",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "SeatPassRequired",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "StakeNotConfirmed",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "TableFull",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "TableNotFilling",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "TooEarlyToAbort",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "TooEarlyToCancel",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "XAccountAlreadySeated",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ZamaProtocolUnsupported",
    "type": "error"
  },
  {
    "inputs": [],
    "name": "ZeroAddress",
    "type": "error"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint40",
        "name": "dealtAt",
        "type": "uint40"
      }
    ],
    "name": "Dealt",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "to",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint64",
        "name": "amount",
        "type": "uint64"
      }
    ],
    "name": "HouseWithdrawn",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": false,
        "internalType": "bool",
        "name": "paused",
        "type": "bool"
      }
    ],
    "name": "NewTablesPaused",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "previousOwner",
        "type": "address"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "newOwner",
        "type": "address"
      }
    ],
    "name": "OwnershipTransferred",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "player",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "uint64",
        "name": "amount",
        "type": "uint64"
      }
    ],
    "name": "Paid",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "address",
        "name": "signer",
        "type": "address"
      }
    ],
    "name": "PassSignerSet",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "player",
        "type": "address"
      }
    ],
    "name": "Refunded",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      }
    ],
    "name": "RevealBegun",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "moon",
        "type": "uint8"
      }
    ],
    "name": "Sealed",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "player",
        "type": "address"
      }
    ],
    "name": "SeatConfirmed",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "player",
        "type": "address"
      }
    ],
    "name": "SeatLeft",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "player",
        "type": "address"
      }
    ],
    "name": "SeatRefused",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "player",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "bool",
        "name": "blind",
        "type": "bool"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "stakeCheck",
        "type": "bytes32"
      }
    ],
    "name": "SeatTaken",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "wolfA",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "uint8",
        "name": "wolfB",
        "type": "uint8"
      },
      {
        "indexed": false,
        "internalType": "uint64",
        "name": "house",
        "type": "uint64"
      }
    ],
    "name": "Settled",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      }
    ],
    "name": "TableAborted",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      }
    ],
    "name": "TableCancelled",
    "type": "event"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": true,
        "internalType": "uint256",
        "name": "table",
        "type": "uint256"
      },
      {
        "indexed": true,
        "internalType": "address",
        "name": "creator",
        "type": "address"
      },
      {
        "indexed": false,
        "internalType": "bytes32",
        "name": "name",
        "type": "bytes32"
      },
      {
        "indexed": false,
        "internalType": "uint32",
        "name": "moonSecs",
        "type": "uint32"
      },
      {
        "indexed": false,
        "internalType": "bool",
        "name": "verified",
        "type": "bool"
      },
      {
        "indexed": false,
        "internalType": "bool",
        "name": "botsFill",
        "type": "bool"
      }
    ],
    "name": "TableCreated",
    "type": "event"
  },
  {
    "stateMutability": "nonpayable",
    "type": "fallback"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "abort",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "beginReveal",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "cancel",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "confidentialProtocolId",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      },
      {
        "internalType": "bytes",
        "name": "cleartexts",
        "type": "bytes"
      },
      {
        "internalType": "bytes",
        "name": "proof",
        "type": "bytes"
      }
    ],
    "name": "confirmSeat",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "bytes32",
        "name": "name",
        "type": "bytes32"
      },
      {
        "internalType": "uint32",
        "name": "moonSecs",
        "type": "uint32"
      },
      {
        "internalType": "bool",
        "name": "verified",
        "type": "bool"
      },
      {
        "internalType": "bool",
        "name": "botsFill",
        "type": "bool"
      }
    ],
    "name": "createTable",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "houseBalance",
    "outputs": [
      {
        "internalType": "uint64",
        "name": "",
        "type": "uint64"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "leave",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "newTablesPaused",
    "outputs": [
      {
        "internalType": "bool",
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      },
      {
        "internalType": "address",
        "name": "from",
        "type": "address"
      },
      {
        "internalType": "euint64",
        "name": "amount",
        "type": "bytes32"
      },
      {
        "internalType": "bytes",
        "name": "data",
        "type": "bytes"
      }
    ],
    "name": "onConfidentialTransferReceived",
    "outputs": [
      {
        "internalType": "ebool",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "owner",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "passSigner",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "bool",
        "name": "paused",
        "type": "bool"
      }
    ],
    "name": "pauseNewTables",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "uint8",
        "name": "from",
        "type": "uint8"
      },
      {
        "internalType": "uint8",
        "name": "to",
        "type": "uint8"
      }
    ],
    "name": "pay",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "renounceOwnership",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "externalEuint8",
        "name": "pick",
        "type": "bytes32"
      },
      {
        "internalType": "bytes",
        "name": "proof",
        "type": "bytes"
      }
    ],
    "name": "seal",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "seatPassDomain",
    "outputs": [
      {
        "internalType": "bytes32",
        "name": "",
        "type": "bytes32"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "signer",
        "type": "address"
      }
    ],
    "name": "setPassSigner",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "bytes",
        "name": "cleartexts",
        "type": "bytes"
      },
      {
        "internalType": "bytes",
        "name": "proof",
        "type": "bytes"
      }
    ],
    "name": "settle",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "tableCount",
    "outputs": [
      {
        "internalType": "uint256",
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "token",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "newOwner",
        "type": "address"
      }
    ],
    "name": "transferOwnership",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "views",
    "outputs": [
      {
        "internalType": "address",
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "address",
        "name": "to",
        "type": "address"
      }
    ],
    "name": "withdrawHouse",
    "outputs": [],
    "stateMutability": "nonpayable",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      }
    ],
    "name": "handlesOf",
    "outputs": [
      {
        "internalType": "ebool",
        "name": "stakeCheck",
        "type": "bytes32"
      },
      {
        "internalType": "euint8",
        "name": "card",
        "type": "bytes32"
      },
      {
        "internalType": "euint8",
        "name": "points",
        "type": "bytes32"
      },
      {
        "internalType": "euint8[3]",
        "name": "picks",
        "type": "bytes32[3]"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "revealHandles",
    "outputs": [
      {
        "internalType": "bytes32[]",
        "name": "",
        "type": "bytes32[]"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "rules",
    "outputs": [
      {
        "internalType": "uint8",
        "name": "seats",
        "type": "uint8"
      },
      {
        "internalType": "uint8",
        "name": "wolves",
        "type": "uint8"
      },
      {
        "internalType": "uint64",
        "name": "stake",
        "type": "uint64"
      },
      {
        "internalType": "uint256",
        "name": "houseBps",
        "type": "uint256"
      },
      {
        "internalType": "uint256",
        "name": "villagerSharePct",
        "type": "uint256"
      },
      {
        "internalType": "uint8",
        "name": "moons",
        "type": "uint8"
      },
      {
        "internalType": "uint32",
        "name": "graceSecs",
        "type": "uint32"
      },
      {
        "internalType": "uint32",
        "name": "minMoonSecs",
        "type": "uint32"
      },
      {
        "internalType": "uint32",
        "name": "maxMoonSecs",
        "type": "uint32"
      },
      {
        "internalType": "uint32",
        "name": "fillTimeoutSecs",
        "type": "uint32"
      },
      {
        "internalType": "uint32",
        "name": "settleTimeoutSecs",
        "type": "uint32"
      }
    ],
    "stateMutability": "pure",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      },
      {
        "internalType": "address",
        "name": "player",
        "type": "address"
      }
    ],
    "name": "seatOf",
    "outputs": [
      {
        "internalType": "bool",
        "name": "seated",
        "type": "bool"
      },
      {
        "internalType": "uint8",
        "name": "seat",
        "type": "uint8"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "seatsOf",
    "outputs": [
      {
        "components": [
          {
            "internalType": "address",
            "name": "player",
            "type": "address"
          },
          {
            "internalType": "enum SeatState",
            "name": "state",
            "type": "uint8"
          },
          {
            "internalType": "bool",
            "name": "blind",
            "type": "bool"
          },
          {
            "internalType": "bool",
            "name": "paid",
            "type": "bool"
          },
          {
            "internalType": "uint8",
            "name": "sealedMask",
            "type": "uint8"
          },
          {
            "internalType": "uint64",
            "name": "owed",
            "type": "uint64"
          }
        ],
        "internalType": "struct Seat[15]",
        "name": "",
        "type": "tuple[15]"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [
      {
        "internalType": "uint256",
        "name": "id",
        "type": "uint256"
      }
    ],
    "name": "tableInfo",
    "outputs": [
      {
        "components": [
          {
            "internalType": "bytes32",
            "name": "name",
            "type": "bytes32"
          },
          {
            "internalType": "address",
            "name": "creator",
            "type": "address"
          },
          {
            "internalType": "enum Phase",
            "name": "phase",
            "type": "uint8"
          },
          {
            "internalType": "uint32",
            "name": "moonSecs",
            "type": "uint32"
          },
          {
            "internalType": "bool",
            "name": "verified",
            "type": "bool"
          },
          {
            "internalType": "bool",
            "name": "botsFill",
            "type": "bool"
          },
          {
            "internalType": "uint8",
            "name": "taken",
            "type": "uint8"
          },
          {
            "internalType": "uint8",
            "name": "confirmed",
            "type": "uint8"
          },
          {
            "internalType": "uint40",
            "name": "createdAt",
            "type": "uint40"
          },
          {
            "internalType": "uint40",
            "name": "dealtAt",
            "type": "uint40"
          },
          {
            "internalType": "uint8",
            "name": "moon",
            "type": "uint8"
          },
          {
            "internalType": "uint256",
            "name": "nightEnd",
            "type": "uint256"
          },
          {
            "internalType": "uint8",
            "name": "wolfA",
            "type": "uint8"
          },
          {
            "internalType": "uint8",
            "name": "wolfB",
            "type": "uint8"
          },
          {
            "internalType": "uint64",
            "name": "house",
            "type": "uint64"
          }
        ],
        "internalType": "struct HowlViews.TableView",
        "name": "v",
        "type": "tuple"
      }
    ],
    "stateMutability": "view",
    "type": "function"
  },
  {
    "inputs": [],
    "name": "InvalidKMSSignatures",
    "type": "error"
  },
  {
    "anonymous": false,
    "inputs": [
      {
        "indexed": false,
        "internalType": "bytes32[]",
        "name": "handlesList",
        "type": "bytes32[]"
      },
      {
        "indexed": false,
        "internalType": "bytes",
        "name": "abiEncodedCleartexts",
        "type": "bytes"
      }
    ],
    "name": "PublicDecryptionVerified",
    "type": "event"
  },
  {
    "inputs": [
      {
        "internalType": "bytes32",
        "name": "handle",
        "type": "bytes32"
      },
      {
        "internalType": "address",
        "name": "sender",
        "type": "address"
      }
    ],
    "name": "SenderNotAllowedToUseHandle",
    "type": "error"
  },
  {
    "type": "error",
    "name": "KMSInvalidSigner",
    "inputs": [
      {
        "type": "address",
        "name": "invalidSigner"
      }
    ]
  },
  {
    "type": "error",
    "name": "KMSSignatureThresholdNotReached",
    "inputs": [
      {
        "type": "uint256",
        "name": "numSignatures"
      }
    ]
  },
  {
    "type": "error",
    "name": "KMSZeroSignature",
    "inputs": []
  },
  {
    "type": "error",
    "name": "EmptyDecryptionProof",
    "inputs": []
  },
  {
    "type": "error",
    "name": "DeserializingDecryptionProofFail",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidSigner",
    "inputs": [
      {
        "type": "address",
        "name": "signerRecovered"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotASigner",
    "inputs": []
  },
  {
    "type": "error",
    "name": "SignatureThresholdNotReached",
    "inputs": [
      {
        "type": "uint256",
        "name": "numSignatures"
      }
    ]
  },
  {
    "type": "error",
    "name": "SignaturesVerificationFailed",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ZeroSignature",
    "inputs": []
  },
  {
    "type": "error",
    "name": "EmptyInputProof",
    "inputs": []
  },
  {
    "type": "error",
    "name": "DeserializingInputProofFail",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidInputHandle",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidIndex",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidHandleVersion",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidChainId",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ECDSAInvalidSignature",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ECDSAInvalidSignatureLength",
    "inputs": [
      {
        "type": "uint256",
        "name": "length"
      }
    ]
  },
  {
    "type": "error",
    "name": "ECDSAInvalidSignatureS",
    "inputs": [
      {
        "type": "bytes32",
        "name": "s"
      }
    ]
  },
  {
    "type": "error",
    "name": "ACLNotAllowed",
    "inputs": [
      {
        "type": "bytes32",
        "name": "handle"
      },
      {
        "type": "address",
        "name": "account"
      }
    ]
  },
  {
    "type": "error",
    "name": "SenderNotAllowed",
    "inputs": [
      {
        "type": "address",
        "name": "sender"
      }
    ]
  },
  {
    "type": "error",
    "name": "SenderDenied",
    "inputs": [
      {
        "type": "address",
        "name": "sender"
      }
    ]
  },
  {
    "type": "error",
    "name": "HCUTransactionLimitExceeded",
    "inputs": []
  },
  {
    "type": "error",
    "name": "HCUTransactionDepthLimitExceeded",
    "inputs": []
  }
] as const;
