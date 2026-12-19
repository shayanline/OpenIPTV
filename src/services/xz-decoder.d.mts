export const memory: { readonly buffer: ArrayBuffer };
export function create_context(): number;
export function destroy_context(context: number): void;
export function supply_input(context: number, size: number): void;
export function get_next_output(context: number): number;
