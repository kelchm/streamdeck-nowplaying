const {
  copyFileSync,
  existsSync,
  mkdirSync,
  statSync,
} = require("node:fs");
const { dirname, join, basename } = require("node:path");

function linuxLibc() {
  const report = process.report?.getReport();
  return report?.header?.glibcVersionRuntime ? "gnu" : "musl";
}

function nativePackageName() {
  const key = `${process.platform}-${process.arch}`;
  const packages = {
    "darwin-arm64": "node-nowplaying-darwin-universal",
    "darwin-x64": "node-nowplaying-darwin-universal",
    "win32-arm64": "node-nowplaying-win32-arm64-msvc",
    "win32-x64": "node-nowplaying-win32-x64-msvc",
    "linux-arm64": `node-nowplaying-linux-arm64-${linuxLibc()}`,
    "linux-x64": `node-nowplaying-linux-x64-${linuxLibc()}`,
  };
  return packages[key];
}

const nativePackage = nativePackageName();
if (!nativePackage) {
  console.warn(
    `[nowplaying] No packaged native binding for ${process.platform}-${process.arch}`,
  );
  process.exit(0);
}

try {
  const source = require.resolve(nativePackage);
  const wrapperDirectory = dirname(
    require.resolve("node-nowplaying/package.json"),
  );
  const destination = join(wrapperDirectory, basename(source));
  mkdirSync(wrapperDirectory, { recursive: true });
  if (
    !existsSync(destination) ||
    statSync(destination).size !== statSync(source).size
  ) {
    copyFileSync(source, destination);
    console.log(`[nowplaying] Installed native binding: ${basename(source)}`);
  } else {
    console.log(`[nowplaying] Native binding already installed: ${basename(source)}`);
  }
} catch (error) {
  console.error(
    `[nowplaying] Failed to install ${nativePackage}'s native binding:`,
    error,
  );
  process.exitCode = 1;
}
