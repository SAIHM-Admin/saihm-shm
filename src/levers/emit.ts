import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "../store/atomic_write.js";
import { LEVER_CATALOG } from "./catalog.js";

export function leverCatalogJson(): string {
  return `${JSON.stringify(LEVER_CATALOG, null, 2)}\n`;
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const out = process.argv[2];
  if (out === undefined || process.argv.length !== 3) {
    process.stderr.write("usage: node dist/levers/emit.js <out.json>\n");
    process.exitCode = 2;
  } else {
    writeFileAtomic(out, leverCatalogJson()).catch((e: unknown) => {
      process.stderr.write(`levers/emit: ${(e as Error)?.message ?? String(e)}\n`);
      process.exitCode = 1;
    });
  }
}
