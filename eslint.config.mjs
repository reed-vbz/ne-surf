import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Run with the existing lint gate on every PR. Keep device plugins out of
// shared screens, and keep request handlers and private SDKs on the server.
const deviceMessage = "Use @/lib/platform for device features and private API requests.";
const serverAndDevice = {
  group: ["@capacitor/*", "@vercel/blob", "node:*", "next/server", "**/app/api/**", "**/*.server", "**/liveBuoys/fetch", "**/platform/web*"],
  message: deviceMessage,
};
const deviceGlobals = ["localStorage", "sessionStorage", "indexedDB", "Notification"];
const restrict = names => ["error", { globals: names, checkGlobalObject: true }];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["components/**/*.{ts,tsx,js,jsx}", "lib/**/*.{ts,tsx,js,jsx}", "app/**/*.{ts,tsx,js,jsx}"],
    ignores: [
      "**/*.test.*", "lib/platform/**", "lib/*.server.ts", "lib/liveBuoys/fetch.ts",
      "app/api/**", "app/verify-spots/**", "app/mountains/*/page.tsx",
      "components/verify/**", "components/app/{AppShell,InstallButton}.tsx",
    ],
    rules: {
      "no-restricted-globals": restrict(deviceGlobals),
      "no-restricted-imports": ["error", { patterns: [serverAndDevice] }],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='navigator'][property.name=/^(geolocation|share|canShare|clipboard|vibrate|permissions|serviceWorker)$/]",
          message: deviceMessage,
        },
        { selector: "Literal[value=/^\\/api\\//], TemplateElement[value.raw=/^\\/api\\//]", message: deviceMessage },
      ],
    },
  },
  {
    files: [
      "lib/{forecast,forecastInputs,seriesTimes,forecastLink,conditions,snow,snowSummary,weatherGrid,answers,sun}.ts",
      "lib/quality/**/*.ts", "components/{feed,storm}/model.ts", "components/mountains/mountainData.ts",
    ],
    ignores: ["**/*.test.*"],
    rules: {
      "no-restricted-globals": restrict([...deviceGlobals, "navigator", "window", "document", "fetch", "location"]),
      "no-restricted-imports": ["error", { patterns: [serverAndDevice, {
        group: ["react", "react/*", "next", "next/*", "**/cache", "**/platform", "**/platform/**", "**/use[A-Z]*"],
        caseSensitive: true,
        message: "Pass data into forecast calculations. Keep rendering, hooks and device access in the caller.",
      }] }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".vercel/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "public/vendor/**",
    "workers/.venv/**",
    "workers/.scratch/**",
  ]),
]);

export default eslintConfig;
