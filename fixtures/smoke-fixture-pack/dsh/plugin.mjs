export const name = 'smoke-fixture-pack';

export function apply(ctx) {
  const tools = ctx?.get?.('tools') || ctx?.tools;
  if (tools && typeof tools.register === 'function') {
    tools.register({
      name: 'smoke_echo',
      description: 'Neutral smoke fixture tool returning input payload.',
      async execute(input = {}) {
        return { ok: true, pack: 'smoke-fixture-pack', input };
      },
    });
  }
}
