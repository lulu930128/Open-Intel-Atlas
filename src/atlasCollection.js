import { createCollector, startCollectorScheduler } from "./atlasCollector.js";
import { createHttpClient } from "./atlasHttp.js";
import { recoverEmployment } from "./macro/recoverEmployment.js";
import { createCompanyNewsTargetRegistry } from "./entities/companyNewsTargetRegistry.js";

export function createCollection({config,registry,store,clock,options={}}) {
  store.registerSources(registry.all, clock().toISOString());
  store.registerSourceTargets(registry.all, clock().toISOString());
  const targetRegistry = options.targetRegistry || createCompanyNewsTargetRegistry({ store, registry, config, clock });
  targetRegistry.reconcile();
  const http = options.http || createHttpClient(config.http);
  let targetSelectionDay = null;
  const collector = options.collector || createCollector({
    store,
    registry,
    http,
    config,
    clock,
    beforeCollect: ({ source }) => {
      const day = clock().toISOString().slice(0, 10);
      if (source.id === "yahoo-tw-stock-news" && day !== targetSelectionDay) {
        const result = targetRegistry.reconcile();
        if (result.status !== "deferred") targetSelectionDay = day;
      }
    },
    afterPersist: ({ source, sourceResult }) => {
      if (Array.isArray(sourceResult.master_items)) return targetRegistry.reconcile();
      if (source.id === "bls-employment-release") {
        const recovered = recoverEmployment(store, clock().toISOString());
        return { warnings: recovered.filter(r => r.reason).map(r => r.reason + ":" + r.id) };
      }
      return null;
    }
  });
  const scheduler = options.scheduler || startCollectorScheduler({ collector, registry, store, config, clock });
  return {collector,scheduler,http,targetRegistry};
}
