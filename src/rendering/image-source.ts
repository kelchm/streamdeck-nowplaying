import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export function resolveImageInput(source: string): Buffer | string {
  if (source.startsWith("data:")) {
    const comma = source.indexOf(",");
    if (comma < 0) throw new Error("Invalid artwork data URL");
    return Buffer.from(source.slice(comma + 1), "base64");
  }

  if (source.startsWith("file:")) return fileURLToPath(source);
  if (isAbsolute(source) && existsSync(source)) return source;
  return Buffer.from(source, "base64");
}
