// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// expo-sqlite on web: load its wa-sqlite .wasm as an asset.
config.resolver.assetExts.push("wasm");

// expo-sqlite on web needs SharedArrayBuffer, which needs cross-origin isolation. The dev server
// sends these; web hosts and the Tauri shell must send the same two headers.
const enhance = config.server.enhanceMiddleware;
config.server.enhanceMiddleware = (middleware, server) => {
  const inner = enhance ? enhance(middleware, server) : middleware;
  return (req, res, next) => {
    res.setHeader("Cross-Origin-Embedder-Policy", "credentialless");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    return inner(req, res, next);
  };
};

module.exports = config;
