type SleeveApplyReason = 'product' | 'legacy' | 'component' | 'count' | 'inventory' | 'sealed' | 'applied';

export function sleeveApplyReasons(
 products: readonly unknown[], legacy: boolean, eligible: boolean,
 count: {inspection_status?: unknown} | undefined, c: {inventory_status?: unknown; seal_status?: unknown},
 used: number, quantity: number,
) {
 const reasons: SleeveApplyReason[] = [];
 // Each predicate is the negation of one term of the original canApply condition.
 if (!(products.length > 0)) reasons.push('product');
 if (legacy) reasons.push('legacy');
 if (!eligible) reasons.push('component');
 if (count?.inspection_status !== 'checked') reasons.push('count');
 if (c.inventory_status !== 'in_collection') reasons.push('inventory');
 if (c.seal_status === 'sealed') reasons.push('sealed');
 if (!(used < quantity)) reasons.push('applied');
 return reasons;
}
