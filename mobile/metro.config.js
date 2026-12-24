const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// @aaharvatika/shared lives next to this folder (linked with "file:../shared"). Metro must watch it, and the one
// dependency it has (zod) must come from THIS install even when the repo root has not been installed.
config.watchFolders = [path.resolve(__dirname, "../shared")];
config.resolver.extraNodeModules = { zod: path.resolve(__dirname, "node_modules/zod") };

module.exports = config;
