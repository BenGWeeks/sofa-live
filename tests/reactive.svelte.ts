/** A reactive object (Svelte state) for tests: change its fields and a mounted component's props follow. */
export function reactive<T extends object>(value: T): T {
  const state = $state(value);
  return state;
}
