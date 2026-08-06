const { rmSync } = require("node:fs");
const { resolve, dirname } = require("node:path");

const projectRoot = resolve(__dirname, "..");
const outputDirectory = resolve(projectRoot, "bin");

if (dirname(outputDirectory) !== projectRoot) {
  throw new Error(`Refusing to clean unexpected path: ${outputDirectory}`);
}

rmSync(outputDirectory, { recursive: true, force: true });
