interface ShutdownService {
  shutdown(): Promise<void>;
}

export interface ApplicationShutdownServices {
  productionEngine: ShutdownService | null;
  agentTerminal: ShutdownService | null;
  batchAgentRunner: ShutdownService | null;
  narrationFileStager: ShutdownService | null;
}

/**
 * Preserve the narration suspension boundary: Utility must finish (or fail)
 * before Main aborts the provider file stager behind its adapter.
 */
export async function shutdownApplicationServices(
  services: ApplicationShutdownServices,
): Promise<void> {
  await settle(services.productionEngine);
  await Promise.allSettled([
    shutdown(services.agentTerminal),
    shutdown(services.batchAgentRunner),
  ]);
  await settle(services.narrationFileStager);
}

async function settle(service: ShutdownService | null): Promise<void> {
  await shutdown(service).catch(() => undefined);
}

async function shutdown(service: ShutdownService | null): Promise<void> {
  await service?.shutdown();
}
