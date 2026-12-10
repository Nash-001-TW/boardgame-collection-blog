// PUI-Q454: shipping, tax and fees belong to the order, so collections only have to carry the item value.
// The allocation target is MIN(item subtotal, net), floored at 0: an order discount or refund that pulls net below the item
// subtotal lowers the target too, because writes never allow allocating more than net.
// Anything between target and net is complete: fees kept on the order (allocated = items) and fees spread into
// the lines (allocated = net) are both valid bookkeeping. Above net stays over-allocation, as before.
// `o` is a v2_purchase_orders alias and `r` a v2_purchase_order_reconciliation alias for the same order.

// Never below 0: a legacy order whose net went negative (refund above items) has nothing to allocate.
const target = (o: string, r: string) => `MAX(MIN(${o}.item_subtotal_minor,${r}.paid_minor),0)`;
export const allocationTargetSql = target;
export const itemUnallocatedSql = (o: string, r: string) => `MAX(${target(o, r)}-${r}.allocated_minor,0)`;
export const orderFeeSql = (o: string, r: string) => `MAX(${r}.paid_minor-MAX(${r}.allocated_minor,${target(o, r)}),0)`;
export const allocationCoveredSql = (o: string, r: string) => `MIN(${r}.allocated_minor,${target(o, r)})`;
export const allocationCompleteSql = (o: string, r: string) =>
    `(${r}.allocated_minor>=${target(o, r)} AND ${r}.allocated_minor<=${r}.paid_minor)`;

export interface AllocationState {
    target: bigint;
    itemUnallocated: bigint;
    orderFee: bigint;
    excess: bigint;
    complete: boolean;
}

/** Same rules as the SQL fragments, for pages that already hold one order's reconciliation row. */
export function allocationState(row: Record<string, unknown>): AllocationState {
    const subtotal = BigInt(Number(row.item_subtotal_minor ?? 0));
    const net = BigInt(Number(row.paid_minor ?? 0));
    const allocated = BigInt(Number(row.allocated_minor ?? 0));
    const lower = subtotal < net ? subtotal : net;
    const goal = lower > 0n ? lower : 0n;
    const kept = allocated > goal ? allocated : goal;
    return {
        target: goal,
        itemUnallocated: goal > allocated ? goal - allocated : 0n,
        orderFee: net > kept ? net - kept : 0n,
        excess: allocated > net ? allocated - net : 0n,
        complete: allocated >= goal && allocated <= net,
    };
}
