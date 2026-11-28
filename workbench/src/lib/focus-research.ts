/** Focus the research start's goal or its required canvas action. It lives inside the
 *  workbench shadow root and mounts after the route switch, so the focus is
 *  deferred one task. */
export function focusResearchEntry(): void {
  window.setTimeout(() => {
    const root = document.querySelector('[data-native-workbench]')?.shadowRoot;
    root?.querySelector<HTMLElement>('[data-research-goal-create-canvas], [data-research-goal-entry]:not(:disabled)')?.focus();
  }, 0);
}
