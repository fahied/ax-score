import * as fs from "fs";
import * as path from "path";
import { StoreIO, StoreShape } from "./sessionStore";

/**
 * JSON-file-backed StoreIO in the extension's globalStorage.
 * - load: tolerates a missing/corrupt file (returns empty, never crashes activation)
 * - save: debounced; one write per burst of turns
 */
export class FileStore implements StoreIO {
  private file: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(globalStorage: string) {
    this.file = path.join(globalStorage, "ax-scores.json");
  }

  load(): StoreShape {
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      const shape = JSON.parse(raw) as StoreShape;
      if (shape && typeof shape === "object") return shape;
      return {};
    } catch {
      return {};
    }
  }

  save(shape: StoreShape): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(shape, null, 2) + "\n");
      } catch {
        /* persistence is best-effort; in-memory shape stays authoritative */
      }
    }, 150);
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
