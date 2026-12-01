const costStatuses: readonly string[] = ['paid', 'partially_received', 'completed'];

export const purchaseCostStatusSql = `(${costStatuses.map(status => "'"+status+"'").join(',')})`;
export const purchaseCountsTowardCost = (status: string) => costStatuses.includes(status);
