import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // Demo recording: no Next.js dev badge in the corner of the page.
  devIndicators: false,
  experimental: {
    agentFeedback: false,
  },
  cacheComponents: true,
  // Taurus Vault libraries use Node's crypto/Buffer; load them natively in
  // the /api/vault and /api/ledger route handlers instead of bundling them.
  serverExternalPackages: [
    "@tachibtc/taurus-vault-core",
    "@tachibtc/taurus-wallet-aggregator",
    "bitcoinjs-lib",
    "@bitcoinerlab/secp256k1",
  ],
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
