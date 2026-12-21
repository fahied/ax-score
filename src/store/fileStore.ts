import * as fs from "fs";
import * as path from "path";
import { StoreIO, StoreShape } from "./sessionStore";

/**
 * JSON-file-backed StoreIO in the extension's globalStorage.
 *
 * The IN-MEMORY shape is authoritative; disk is a backup + reload source.
 * (Earlier builds re-read the file on every load(), but writes were
 * debounced 150 ms — so a load() right after a save() saw the stale file
 * and the sidebar / status bar were fed empty data. Fixed by caching.)
 * - load: seeds from disk once, then serves the in-memory shape
 * - save: updates memory immediately, flushes to disk (debounced)
 */
export class FileStore implements StoreIO {
  private file: string;
  private memory: StoreShape | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(globalStorage: string) {
    this.file = path.join(globalStorage, "ax-scores.json");
  }

  private readDisk(): StoreShape {
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      const shape = JSON.parse(raw) as StoreShape;
      if (shape && typeof shape === "object") return shape;
      return {};
    } catch {
      return {};
    }
  }

  load(): StoreShape {
    if (this.memory === null) {
      this.memory = this.readDisk();
    }
    return this.memory;
  }

  save(shape: StoreShape): void {
    // Memory is updated immediately — the next load() in the same tick sees it.
    this.memory = shape;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(this.memory ?? {}, null, 2) + "\n");
      } catch {
        /* persistence is best-effort; memory stays authoritative */
      }
    }, 150);
  }

  dispose(): void {
    // Flush any pending write so a window close doesn't lose the last turn.
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      try {
        if (this.memory) {
          fs.mkdirSync(path.dirname(this.file), { recursive: true });
          fs.writeFileSync(this.file, JSON.stringify(this.memory, null, 2) + "\n");
        }
      } catch {
        /* best effort */
      }
    }
  }
}
