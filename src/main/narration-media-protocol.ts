import { protocol } from "electron";

import {
  NarrationMediaGrantStore,
  narrationMediaScheme,
} from "./narration-media-grant-store";

export function registerNarrationMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: narrationMediaScheme,
      privileges: {
        corsEnabled: true,
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
      },
    },
  ]);
}

export function installNarrationMediaProtocol(
  store: NarrationMediaGrantStore,
): void {
  protocol.handle(narrationMediaScheme, (request) => store.handle(request));
}
