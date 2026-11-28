/**
 * Extension hook registry installed by D5 so D6 (domain packs) and D7 (updater)
 * plug cleanly into apps/desktop/src/main.mjs without cross-file merge conflicts.
 */

export function createExtensionHooks({
  domainPackController = null,
  updaterController = null,
} = {}) {
  let activeDomainPackController = domainPackController;
  let activeUpdaterController = updaterController;

  return {
    registerDomainPackController(controller) {
      activeDomainPackController = controller;
    },
    getDomainPackController() {
      return activeDomainPackController;
    },
    registerUpdaterController(controller) {
      activeUpdaterController = controller;
    },
    getUpdaterController() {
      return activeUpdaterController;
    },
    async runBootPrechecks(context) {
      const results = {
        updater: null,
        domainPacks: null,
      };
      if (activeUpdaterController?.evaluateBoot) {
        results.updater = await activeUpdaterController.evaluateBoot(context);
      }
      if (activeDomainPackController?.prepareForBoot) {
        const safeMode = Boolean(context?.safeMode || results.updater?.safeMode);
        results.domainPacks = await activeDomainPackController.prepareForBoot({
          ...context,
          safeMode,
        });
      }
      return results;
    },
    getDomainPackOverlayContribution() {
      if (activeDomainPackController?.getOverlayContribution) {
        return activeDomainPackController.getOverlayContribution();
      }
      return {
        domainExtensions: [],
        extraPatches: [],
      };
    },
    async resolveDomainPackAsset(packId, relPath) {
      if (activeDomainPackController?.resolvePanelAsset) {
        return activeDomainPackController.resolvePanelAsset(packId, relPath);
      }
      return null;
    },
    async stopDomainSidecars() {
      if (activeDomainPackController?.stopAllSidecars) {
        await activeDomainPackController.stopAllSidecars();
      }
    },
    async getActiveTasksSummary() {
      const extra = [];
      if (activeDomainPackController?.getActiveWorkSummary) {
        const list = await activeDomainPackController.getActiveWorkSummary();
        if (Array.isArray(list)) extra.push(...list);
      }
      return extra;
    },
  };
}
