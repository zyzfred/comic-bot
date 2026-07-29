import { startProductionUtilityHost } from "../../../src/engine/production-utility-host";
import { createFixtureProductionUtilityRuntime } from "./adapters";

const parentPort = process.parentPort;

if (parentPort === undefined) {
  throw new Error("The fixture Production Engine must run as an Electron utility process.");
}

startProductionUtilityHost({
  parentPort,
  createRuntime: createFixtureProductionUtilityRuntime,
});
