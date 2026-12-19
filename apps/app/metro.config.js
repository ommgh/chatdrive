// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);

// expo-sqlite on web: load its wa-sqlite .wasm as an asset.
config.resolver.assetExts.push("wasm");

// Cross-origin isolation headers on Metro's responses (bundles, assets). Note that Expo serves the
// HTML document before this middleware, so the page itself isn't isolated in dev. That's fine:
// expo-sqlite only needs SharedArrayBuffer for its synchronous API, and the app uses async calls.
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
