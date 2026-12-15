import {
  MAX_PHYTORY_UI_NODES,
  compilePhytoryUiPromptSlice,
  evaluatePhytoryUiProgram,
  parsePhytoryUi,
  type PhytoryUiBlockDescriptor,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import type {
  BlockCatalog,
  BlockSpec,
  EvaluatedSurfaceNode,
  GenerativeSurfaceSource,
  SurfaceEvaluation,
} from './types.ts';

export function defineBlockSpec<TProps, TContext = unknown>(
  spec: BlockSpec<TProps, TContext>,
): BlockSpec<TProps, TContext> {
  return spec;
}

export function createBlockCatalog<TContext = unknown>(
  id: string,
  specs: readonly BlockSpec<any, TContext>[],
): BlockCatalog<TContext> {
  const byName = new Map<string, BlockSpec<unknown, TContext>>();
  for (const spec of specs) {
    byName.set(spec.name, spec as BlockSpec<unknown, TContext>);
  }

  let cachedProtocolSpecs: readonly PhytoryUiBlockDescriptor[] | null = null;
  let cachedPromptSlice: string | null = null;

  const toProtocolSpecs = (): readonly PhytoryUiBlockDescriptor[] => {
    if (cachedProtocolSpecs) return cachedProtocolSpecs;
    const list: PhytoryUiBlockDescriptor[] = [];
    for (const spec of byName.values()) {
      if (spec.provenanceLocked || !spec.positionalArgs || spec.positionalArgs.length === 0) {
        continue;
      }
      list.push({
        name: spec.name,
        positionalArgs: spec.positionalArgs,
        minArgs: spec.minArgs ?? 1,
        maxArgs: spec.maxArgs ?? spec.positionalArgs.length,
        childArgIndices: spec.childArgIndices ?? [],
        stateVarArgIndices: spec.stateVarArgIndices ?? [],
        actionArgIndices: spec.actionArgIndices ?? [],
        promptDescription: spec.promptDescription,
        provenanceLocked: false,
      });
    }
    cachedProtocolSpecs = Object.freeze(list);
    return cachedProtocolSpecs;
  };

  const toSystemPromptSlice = (): string => {
    if (cachedPromptSlice !== null) return cachedPromptSlice;
    cachedPromptSlice = compilePhytoryUiPromptSlice(toProtocolSpecs());
    return cachedPromptSlice;
  };

  return {
    id,
    specs: [...byName.values()],
    get: (name: string) => byName.get(name),
    has: (name: string) => byName.has(name),
    toProtocolSpecs,
    toSystemPromptSlice,
  };
}

function extractChildrenFromEvaluatedProps(
  spec: BlockSpec<unknown, unknown>,
  rawProps: Record<string, unknown>,
): string[] {
  if (!spec.positionalArgs || !spec.childArgIndices || spec.childArgIndices.length === 0) {
    return [];
  }
  const out: string[] = [];
  for (const idx of spec.childArgIndices) {
    const key = spec.positionalArgs[idx];
    if (!key) continue;
    const val = rawProps[key];
    if (typeof val === 'string') out.push(val);
    else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string') out.push(item);
      }
    }
  }
  return out;
}

function evaluateOpenUiLang<TContext>(
  code: string,
  isStreaming: boolean,
  catalog: BlockCatalog<TContext>,
  stateOverrides: Readonly<Record<string, unknown>> | undefined,
  maxBlocks: number,
): SurfaceEvaluation {
  const protocolSpecs = catalog.toProtocolSpecs();
  const parsed = parsePhytoryUi(code, {
    isStreaming,
    blockSpecs: protocolSpecs,
    maxNodes: maxBlocks,
  });

  if (!parsed.ok) {
    return {
      status: 'failed',
      adapter: 'phytory-ui',
      securityRejected: parsed.securityRejected,
      rootId: null,
      rootIds: [],
      nodes: new Map(),
      unresolvedRefs: parsed.unresolvedRefs,
      initialState: parsed.initialState,
      state: parsed.initialState,
      diagnostics: parsed.errors,
    } as SurfaceEvaluation;
  }

  const prog = evaluatePhytoryUiProgram(
    parsed,
    stateOverrides ? { ...stateOverrides } : {},
    { blockSpecs: protocolSpecs },
  );

  if (!prog.ok) {
    return {
      status: 'failed',
      adapter: 'phytory-ui',
      securityRejected: false,
      rootIds: [],
      nodes: new Map(),
      unresolvedRefs: [],
      initialState: parsed.initialState,
      state: parsed.initialState,
      diagnostics: prog.errors,
    };
  }

  const diagnostics: string[] = [];
  const nodes = new Map<string, EvaluatedSurfaceNode>();
  const streamingUnresolved = new Set<string>(parsed.unresolvedRefs);

  for (const [id, evalNode] of prog.evaluatedNodes.entries()) {
    const spec = catalog.get(evalNode.blockName);
    if (!spec || spec.provenanceLocked || !spec.positionalArgs) {
      diagnostics.push(`Restricted or unregistered block "${evalNode.blockName}" (#${id})`);
      continue;
    }
    const parsedProps = spec.schema.safeParse(evalNode.props);
    if (!parsedProps.success) {
      if (isStreaming) {
        streamingUnresolved.add(id);
        continue;
      }
      const issue = parsedProps.error.issues[0];
      const pathLabel = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      diagnostics.push(
        `Block "${evalNode.blockName}" (#${id}) invalid arguments: ${pathLabel}${issue?.message ?? 'schema mismatch'}`,
      );
      continue;
    }
    const children = extractChildrenFromEvaluatedProps(
      spec as BlockSpec<unknown, unknown>,
      evalNode.props,
    );
    nodes.set(id, {
      id,
      blockName: evalNode.blockName,
      props: parsedProps.data,
      children,
    });
  }

  if (diagnostics.length > 0) {
    return {
      status: 'failed',
      adapter: 'phytory-ui',
      securityRejected: false,
      rootIds: [],
      nodes: new Map(),
      unresolvedRefs: [],
      initialState: parsed.initialState,
      state: prog.state,
      diagnostics,
    };
  }

  const rootIds = prog.rootId ? [prog.rootId] : [];
  if (!isStreaming && (rootIds.length === 0 || !nodes.has(rootIds[0]))) {
    return {
      status: 'failed',
      adapter: 'phytory-ui',
      securityRejected: false,
      rootIds: [],
      nodes: new Map(),
      unresolvedRefs: [],
      initialState: parsed.initialState,
      state: prog.state,
      diagnostics: ['Settled phytory-ui surface did not resolve to a valid root block'],
    };
  }

  return {
    status: isStreaming ? 'streaming' : 'ready',
    adapter: 'phytory-ui',
    securityRejected: false,
    rootIds,
    nodes,
    unresolvedRefs: [...streamingUnresolved],
    initialState: parsed.initialState,
    state: prog.state,
    diagnostics: [],
  };
}

/**
 * Pure zero-DOM evaluation entry point for streaming `phytory-ui` Generative Exploration Blocks
 * (ADR-0032, Clause 2 revised post-ADR-0034).
 */
export function evaluateSurface<TContext = unknown>(
  source: GenerativeSurfaceSource,
  catalog: BlockCatalog<TContext>,
  options?: {
    stateOverrides?: Readonly<Record<string, unknown>>;
    maxBlocks?: number;
  },
): SurfaceEvaluation {
  const maxBlocks = options?.maxBlocks ?? MAX_PHYTORY_UI_NODES;
  return evaluateOpenUiLang(
    source.code,
    source.isStreaming,
    catalog,
    options?.stateOverrides,
    maxBlocks,
  );
}

export function applyLocalStateIntent(
  currentOverrides: Readonly<Record<string, unknown>>,
  initialState: Readonly<Record<string, unknown>>,
  intent: { op: 'set' | 'reset'; key: string; value?: unknown },
): Record<string, unknown> {
  if (intent.op === 'reset') {
    if (!intent.key) return {};
    if (!Object.prototype.hasOwnProperty.call(currentOverrides, intent.key)) {
      return { ...currentOverrides };
    }
    const next = { ...currentOverrides };
    delete next[intent.key];
    return next;
  }
  if (!Object.prototype.hasOwnProperty.call(initialState, intent.key)) {
    return { ...currentOverrides };
  }
  return {
    ...currentOverrides,
    [intent.key]: intent.value,
  };
}
