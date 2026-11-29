// Keep the established host routes and their import-relative runtime paths.
// This package owns ./client; the frozen host implementation remains read-only.
import { apply as applyHost, inject as hostInject } from '../../vendor/thoughtdag/dsh/lib/index.js';
import { safeService } from './host-utils.mjs';
import { registerBrandAssets } from './brand-assets.mjs';
import { registerDomainExtensions } from './domain-extensions.mjs';
import { registerResearchTasks } from './research-tasks.mjs';
import { registerSharedCanvases } from './shared-canvases.mjs';
import { registerWorkbenchState } from './workbench-state.mjs';
import { registerMaterials } from './materials.mjs';
import { registerDbProbe } from './db-probe.mjs';
import { registerWorkbenchChunks } from './workbench-chunks.mjs';
import { registerAcademicTools } from './academic-tools.mjs';
import { buildAnalysisChartTool } from './analysis-chart-tool.mjs';
import { buildStatChartTool } from './stat-chart-tool.mjs';
import { registerSkillsRoutes } from './skills.mjs';
import { registerPhytoryQuestionnaire } from './phytory-questionnaire.mjs';
import { registerPhytoryWizard } from './phytory-wizard.mjs';
import { registerPhytoryWork } from './phytory-work.mjs';
import { registerPhytoryWriting } from './phytory-writing.mjs';
import { registerPhytoryHandoff } from './phytory-handoff.mjs';
import { registerPhytoryChief } from './phytory-chief.mjs';
import { registerPhytoryBgGuard } from './phytory-bg-guard.mjs';
import { registerPhytoryLoops } from './phytory-loops.mjs';
import { registerPhytoryFactory } from './phytory-factory.mjs';
import { registerPhytoryDomainDocs } from './phytory-domain-docs.mjs';
import { registerPhytoryWayfinder } from './phytory-wayfinder.mjs';
import { registerPhytorySpecTickets } from './phytory-spec-tickets.mjs';
import { registerPhytoryExecution } from './phytory-execution.mjs';
import { registerPhytoryReviewDelivery } from './phytory-review-delivery.mjs';
import { registerPhytoryTriage } from './phytory-triage.mjs';
import { registerPhytoryOfflineSandbox } from './phytory-offline-sandbox.mjs';
import { registerPhytoryArchAudit } from './phytory-arch-audit.mjs';
import { registerPhytoryTeach } from './phytory-teach.mjs';
import { registerPhytoryRetro } from './phytory-retro.mjs';
import { registerPhytoryRouterTool } from './phytory-router-tool.mjs';
import { registerPhytoryDiagnosticsTool } from './phytory-diagnostics.mjs';
import { registerSubagentRoutes } from './subagents.mjs';
import { registerSessionStreamRoutes } from './session-stream.mjs';
export { name } from '../../vendor/thoughtdag/dsh/lib/index.js';
export const inject = [...hostInject, 'sessionProjections', 'workspaceRegistry'];

function registerChartTools(ctx, config = {}) {
  const tools = safeService(ctx, 'tools');
  if (!tools || typeof tools.register !== 'function') return () => {};
  const definitions = [
    buildAnalysisChartTool(),
    buildStatChartTool({
      pythonBin: config?.pythonBin ?? config?.python,
      pythonArgs: config?.pythonArgs,
      rscriptPath: config?.rscriptPath,
    }),
  ];
  const mount = () => {
    const disposers = definitions.map(def => tools.register(def));
    return () => {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose();
      }
    };
  };
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench chart tools');
  }
  return mount();
}

export async function apply(ctx, config) {
  registerSharedCanvases(ctx, config);
  registerBrandAssets(ctx, config);
  registerWorkbenchChunks(ctx, config);
  registerMaterials(ctx, config);
  registerDbProbe(ctx, config);
  registerAcademicTools(ctx, config);
  registerPhytoryRouterTool(ctx, config);
  registerPhytoryDiagnosticsTool(ctx, config);
  registerChartTools(ctx, config);
  registerSkillsRoutes(ctx, config);
  registerDomainExtensions(ctx, config);
  registerWorkbenchState(ctx, config);
  registerPhytoryQuestionnaire(ctx, config);
  registerPhytoryWizard(ctx, config);
  registerPhytoryDomainDocs(ctx, config);
  registerPhytoryWayfinder(ctx, config);
  registerPhytorySpecTickets(ctx, config);
  registerPhytoryExecution(ctx, config);
  registerPhytoryReviewDelivery(ctx, config);
  registerPhytoryWork(ctx, config);
  registerPhytoryWriting(ctx, config);
  registerPhytoryHandoff(ctx, config);
  registerPhytoryChief(ctx, config);
  registerPhytoryBgGuard(ctx, config);
  registerPhytoryLoops(ctx, config);
  registerPhytoryFactory(ctx, config);
  registerPhytoryTriage(ctx, config);
  registerPhytoryOfflineSandbox(ctx, config);
  registerPhytoryArchAudit(ctx, config);
  registerPhytoryTeach(ctx, config);
  registerPhytoryRetro(ctx, config);
  registerSubagentRoutes(ctx, config);
  registerSessionStreamRoutes(ctx, config);
  if (config?.taskControl === true) registerResearchTasks(ctx, config);
  await applyHost(ctx, config);
}
