export const name = 'smoke-fixture-pack';
export const inject = ['tools', 'phytorySidecars'];

export function apply(ctx) {
  const tools = ctx?.get?.('tools') || ctx?.tools;
  const sidecars = ctx?.get?.('phytorySidecars') || ctx?.phytorySidecars;
  if (!tools || typeof tools.register !== 'function') return;

  const def = {
    name: 'smoke_echo',
    description: 'Neutral smoke fixture tool returning input payload and read-only sidecar discovery state.',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Optional payload text to echo back.' },
      },
      additionalProperties: true,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(input = {}) {
      return {
        ok: true,
        pack: 'smoke-fixture-pack',
        input,
        sidecar: sidecars?.getEndpoint?.('smoke-fixture-pack') ?? null,
        bindings: sidecars?.getBindings?.('smoke-fixture-pack') ?? {},
      };
    },
  };

  const mount = () => {
    const disposeTool = tools.register(def);
    const disposeSub = typeof sidecars?.onChanged === 'function'
      ? sidecars.onChanged('smoke-fixture-pack', () => {})
      : () => {};
    return () => {
      disposeSub?.();
      disposeTool?.();
    };
  };

  if (typeof ctx?.effect === 'function') {
    ctx.effect(mount, 'smoke-fixture-pack tool');
  } else {
    mount();
  }
}
