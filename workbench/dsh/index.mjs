// Keep the established host routes and their import-relative runtime paths.
// This package owns ./client; the frozen host implementation remains read-only.
import { apply as applyHost, inject as hostInject } from '../../vendor/thoughtdag/dsh/lib/index.js';
import { safeService } from './host-utils.mjs';
import { registerBrandAssets } from './brand-assets.mjs';
import { createDomainPackHostRuntime } from './domain-pack-runtime.mjs';
import { registerDomainPackMcpPreExecuteGuard } from './domain-pack-mcp.mjs';
import { registerDynamicSkillMounting } from './dynamic-skill-mounting.mjs';
import { registerResearchTasks } from './research-tasks.mjs';
import { registerSharedCanvases } from './shared-canvases.mjs';
import { registerWorkbenchState } from './workbench-state.mjs';
import { registerMaterials } from './materials.mjs';
import { registerDbProbe } from './db-probe.mjs';
import { registerWorkbenchChunks } from './workbench-chunks.mjs';
import { registerAcademicTools } from './academic-tools.mjs';
import { buildAnalysisChartTool } from './analysis-chart-tool.mjs';
import { registerFormaTool } from './forma-tool.mjs';
import { buildStatChartTool } from './stat-chart-tool.mjs';
import { registerSkillsRoutes } from './skills.mjs';
import { registerPhytoryWizard } from './phytory-wizard.mjs';
import { registerPhytoryWork } from './phytory-work.mjs';
import { registerPaperDraftGate } from './phytory-paper-draft-gate.mjs';
import { registerPhytoryHandoff } from './phytory-handoff.mjs';
import { registerPhytoryDomainDocs } from './phytory-domain-docs.mjs';
import { registerPhytoryWayfinder } from './phytory-wayfinder.mjs';
import { registerPhytorySpecTickets } from './phytory-spec-tickets.mjs';
import { registerPhytoryExecution } from './phytory-execution.mjs';
import { registerPhytoryReviewDelivery } from './phytory-review-delivery.mjs';
import { registerPhytoryTriage } from './phytory-triage.mjs';
import { registerPhytoryRetro } from './phytory-retro.mjs';
import { registerPhytoryRouterTool } from './phytory-router-tool.mjs';
import { registerPhytoryDiagnosticsTool } from './phytory-diagnostics.mjs';
import { createPhytoryWorkspaceHub } from './phytory-workspace-hub.mjs';
import { registerSubagentRoutes } from './subagents.mjs';
import { registerSessionStreamRoutes } from './session-stream.mjs';
import { registerCanvasTitle } from './canvas-title.mjs';
import { registerCardInteractiveView } from './card-interactive-view.mjs';
import { registerWorkspaceReports } from './workspace-reports.mjs';
import { registerStageActionTool } from './stage-action-tool.mjs';
import { registerPhytoryUiPrompt } from './phytory-ui-prompt.mjs';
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
  const domainRuntime = createDomainPackHostRuntime(config);
  const detachSidecarBridge = domainRuntime.attachHostSidecarBridge();
  const unbindCtx = domainRuntime.bindContext(ctx);
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      detachSidecarBridge();
      unbindCtx();
      domainRuntime.dispose();
    }, 'workbench domain pack host runtime');
  }

  domainRuntime.registerPhytorySidecars(ctx);
  await domainRuntime.loadCatalog();

  const phytoryHub = createPhytoryWorkspaceHub(ctx, config);
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      void phytoryHub.dispose();
    }, 'workbench phytory workspace truth hub');
  }

  const runtimeConfig = { ...config, domainRuntime, phytoryHub };

  registerDomainPackMcpPreExecuteGuard(ctx, {
    domainRuntime,
    stateDir: config?.stateDir,
  });
  domainRuntime.registerDomainModePresets(ctx);
  domainRuntime.registerGlobalDomainPackSkillProvider(ctx);
  domainRuntime.registerExtensionsRoutes(ctx);
  registerDynamicSkillMounting(ctx, runtimeConfig);
  registerSharedCanvases(ctx, config);
  registerBrandAssets(ctx, config);
  registerWorkbenchChunks(ctx, config);
  registerMaterials(ctx, config);
  registerDbProbe(ctx, config);
  registerAcademicTools(ctx, config);
  registerPhytoryRouterTool(ctx, config);
  registerPhytoryDiagnosticsTool(ctx, runtimeConfig);
  registerChartTools(ctx, config);
  registerFormaTool(ctx, config);
  registerSkillsRoutes(ctx, runtimeConfig);
  registerWorkbenchState(ctx, config);
  registerPhytoryWizard(ctx, runtimeConfig);
  registerPhytoryDomainDocs(ctx, runtimeConfig);
  registerPhytoryWayfinder(ctx, runtimeConfig);
  registerPhytorySpecTickets(ctx, runtimeConfig);
  registerPhytoryExecution(ctx, runtimeConfig);
  registerPhytoryReviewDelivery(ctx, runtimeConfig);
  registerPhytoryWork(ctx, runtimeConfig);
  registerPaperDraftGate(ctx, runtimeConfig);
  registerPhytoryHandoff(ctx, runtimeConfig);
  registerPhytoryTriage(ctx, runtimeConfig);
  registerPhytoryRetro(ctx, runtimeConfig);
  registerSubagentRoutes(ctx, config);
  registerSessionStreamRoutes(ctx, config);
  registerCanvasTitle(ctx, config);
  registerCardInteractiveView(ctx, config);
  registerWorkspaceReports(ctx, runtimeConfig);
  registerStageActionTool(ctx, runtimeConfig);
  registerPhytoryUiPrompt(ctx);
  if (config?.taskControl === true) registerResearchTasks(ctx, config);
  await applyHost(ctx, config);
}
