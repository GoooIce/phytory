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
    async runUpdaterBootPrecheck(context) {
      if (activeUpdaterController?.evaluateBoot) {
        return activeUpdaterController.evaluateBoot(context);
      }
      return null;
    },
    async runDomainPackBootPrecheck(context) {
      if (activeDomainPackController?.prepareForBoot) {
        return activeDomainPackController.prepareForBoot(context);
      }
      return null;
    },
    async runBootPrechecks(context) {
      const updater = await this.runUpdaterBootPrecheck(context);
      const safeMode = Boolean(context?.safeMode || updater?.safeMode);
      const domainPacks = await this.runDomainPackBootPrecheck({ ...context, safeMode });
      return { updater, domainPacks };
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
