// Keep the established host routes and their import-relative runtime paths.
// This package owns ./client; the frozen host implementation remains read-only.
import { apply as applyHost, inject as hostInject } from '../../vendor/thoughtdag/dsh/lib/index.js';
import { safeService } from './host-utils.mjs';
import { registerBrandAssets } from './brand-assets.mjs';
import { registerConfinedAssetsRoutes } from './confined-assets.mjs';
import {
  createGenerativeArtifactsService,
  registerGenerativeArtifacts,
} from './generative-artifacts.mjs';
import { registerMcpPreExecuteGuard } from './mcp-pre-execute-guard.mjs';
import { registerPreTurnRouter } from './dynamic-skill-mounting.mjs';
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
import { registerWorkspaceReports } from './workspace-reports.mjs';
import { registerStageActionTool } from './stage-action-tool.mjs';
import { registerPhytoryUiPrompt } from './phytory-ui-prompt.mjs';
import { registerTimelineMemory } from './timeline-memory-host.mjs';
import { registerCuaStatusBridge } from './cua-status-bridge.mjs';
import { registerScreenInkHost } from './screen-ink-host.mjs';
import { registerVoiceRuntime } from './voice-runtime.mjs';
import { registerCanvasVoiceRouting } from './canvas-voice-routing.mjs';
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

function bindIfConfigurable(target, prop, value) {
  if (typeof value !== 'function') return value;
  const desc = Reflect.getOwnPropertyDescriptor(target, prop);
  if (desc && !desc.configurable && !desc.writable) return value;
  return value.bind(target);
}

/**
 * Compatibility shim for the frozen vendored `thoughtdag` host plugin.
 * In dsh 0.3.0, `sessionController.modelCatalog()` moved to `modelController.catalog()`.
 * Keep `modelController` optional (never required in `inject`) so dsh 0.2.x keeps booting,
 * while transparently routing `ctx.sessionController.modelCatalog()` to `modelController.catalog()`
 * whenever `modelController` is available.
 */
export function createHostContextWithModelCatalogCompat(ctx) {
  if (!ctx || (typeof ctx !== 'object' && typeof ctx !== 'function')) return ctx;

  let injectedModelController = null;
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['modelController'], (mCtx) => {
        const svc = safeService(mCtx, 'modelController') ?? null;
        injectedModelController = svc;
        if (typeof mCtx?.effect === 'function') {
          mCtx.effect(() => () => {
            if (injectedModelController === svc) injectedModelController = null;
          }, 'workbench modelController compat');
        }
      });
    } catch { /* optional in dsh 0.2.x */ }
  }

  const resolveModelController = () => (
    injectedModelController
    ?? safeService(ctx, 'modelController')
    ?? safeService(ctx?.root, 'modelController')
    ?? null
  );

  const wrappedControllers = new WeakMap();
  const wrapSessionController = (controller) => {
    if (!controller || (typeof controller !== 'object' && typeof controller !== 'function')) {
      return controller;
    }
    const cached = wrappedControllers.get(controller);
    if (cached) return cached;
    const proxy = new Proxy(controller, {
      get(target, prop) {
        if (prop === 'modelCatalog') {
          const mc = resolveModelController();
          if (mc && typeof mc.catalog === 'function') {
            return (...args) => mc.catalog(...args);
          }
          const legacy = Reflect.get(target, 'modelCatalog', target);
          return bindIfConfigurable(target, 'modelCatalog', legacy);
        }
        const value = Reflect.get(target, prop, target);
        return bindIfConfigurable(target, prop, value);
      },
      has(target, prop) {
        if (prop === 'modelCatalog') {
          const mc = resolveModelController();
          if (mc && typeof mc.catalog === 'function') return true;
        }
        return Reflect.has(target, prop);
      },
    });
    wrappedControllers.set(controller, proxy);
    return proxy;
  };

  return new Proxy(ctx, {
    get(target, prop) {
      if (prop === 'sessionController') {
        const sc = Reflect.get(target, 'sessionController', target);
        const desc = Reflect.getOwnPropertyDescriptor(target, 'sessionController');
        if (desc && !desc.configurable && !desc.writable) return sc;
        return wrapSessionController(sc);
      }
      const value = Reflect.get(target, prop, target);
      return bindIfConfigurable(target, prop, value);
    },
  });
}

export async function apply(ctx, config) {
  const phytoryHub = createPhytoryWorkspaceHub(ctx, config);
  const generativeArtifactsService = createGenerativeArtifactsService(ctx, config);
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      void phytoryHub.dispose();
      void generativeArtifactsService.dispose();
    }, 'workbench phytory workspace truth hub');
  }

  const runtimeConfig = {
    ...config,
    phytoryHub,
    generativeArtifactsService,
    resolveArtifactScopeRoot: (scopeId) => generativeArtifactsService.resolveScopeRoot(scopeId),
  };

  registerMcpPreExecuteGuard(ctx, {
    servers: config?.mcpServers,
    getServers: config?.getMcpServers,
    stateDir: config?.stateDir,
  });
  registerConfinedAssetsRoutes(ctx, runtimeConfig);
  registerGenerativeArtifacts(ctx, runtimeConfig, generativeArtifactsService);
  registerPreTurnRouter(ctx, runtimeConfig);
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
  registerWorkspaceReports(ctx, runtimeConfig);
  registerStageActionTool(ctx, runtimeConfig);
  registerPhytoryUiPrompt(ctx);
  registerTimelineMemory(ctx, runtimeConfig);
  registerCuaStatusBridge(ctx, runtimeConfig);
  registerScreenInkHost(ctx, runtimeConfig);
  registerVoiceRuntime(ctx, runtimeConfig);
  registerCanvasVoiceRouting(ctx, runtimeConfig);
  if (config?.taskControl === true) registerResearchTasks(ctx, config);
  await applyHost(createHostContextWithModelCatalogCompat(ctx), config);
}
