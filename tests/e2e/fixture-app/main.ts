import { startDesktopApplication } from "../../../src/main/desktop-application-host";
import { createFixtureDesktopProductionServices } from "./adapters";

startDesktopApplication({
  applicationName: "静态漫工作台 E2E",
  createProductionServices: createFixtureDesktopProductionServices,
});
