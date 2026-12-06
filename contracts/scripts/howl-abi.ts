// Howl's full ABI at its address, built from the compiled contracts. deploy.ts writes it to
// shared/src/abi.ts, and a contract test checks that file still matches what's compiled.
import { Interface } from "ethers";

type Item = { type: string; name?: string; inputs?: { type: string }[] };
type ReadArtifact = (name: string) => Promise<{ abi: readonly unknown[] }>;

export const HOWL_LIBRARIES = ["HowlSeats", "HowlNight", "HowlEnd"] as const;

/**
 * Everything callable or decodable at Howl's address: Howl itself, the reads its fallback serves
 * (HowlViews), the errors and events its libraries raise inside it, and the errors Zama's
 * protocol contracts can bubble up through it.
 */
export async function buildHowlAbi(readArtifact: ReadArtifact, protocolErrors: readonly string[]): Promise<Item[]> {
  const seen = new Set<string>();
  const merged: Item[] = [];
  const add = (items: readonly unknown[], keep: (i: Item) => boolean) => {
    for (const i of items as Item[]) {
      if (!keep(i)) continue;
      const key = `${i.type}:${i.name ?? ""}(${(i.inputs ?? []).map((x) => x.type).join(",")})`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(i);
    }
  };
  add((await readArtifact("Howl")).abi, () => true);
  add((await readArtifact("HowlViews")).abi, (i) => i.type === "function" || i.type === "error");
  for (const lib of HOWL_LIBRARIES) add((await readArtifact(lib)).abi, (i) => i.type === "error" || i.type === "event");
  add(JSON.parse(new Interface([...protocolErrors]).formatJson()), () => true);
  return merged;
}
