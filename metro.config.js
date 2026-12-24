// Learn more https://docs.expo.dev/guides/customizing-metro
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The Anthropic SDK's ES-module build has circular re-exports; in development
// React Refresh reads every export of a module as soon as it loads, which hits
// those exports before they are initialized and crashes the app. Its CommonJS
// build has no such problem, so point the bare import at it.
const sdkMain = path.join(__dirname, 'node_modules/@anthropic-ai/sdk/index.js');
const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === '@anthropic-ai/sdk') {
    return { type: 'sourceFile', filePath: sdkMain };
  }
  return (upstream ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
