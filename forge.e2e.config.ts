import { createForgeConfig } from "./forge.config";

export default createForgeConfig({
  appBundleId: "com.staticcomic.studio.e2e",
  appName: "静态漫工作台 E2E",
  mainEntry: "tests/e2e/fixture-app/main.ts",
  productionUtilityEntry: "tests/e2e/fixture-app/production-utility.ts",
});
