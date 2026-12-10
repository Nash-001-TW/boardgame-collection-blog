import { authorizeAdminRequest } from './auth/admin-request';
import { HttpError, response, readJson, requireAdminWriteLimit, type NotBggAdminBindings } from './notbgg-admin-api';
import { readCollectionSets, SetMemberElsewhere, writeCollectionSet } from './collection-sets';

export async function handleCollectionSetsRequest(request: Request, bindings: NotBggAdminBindings) {
    try {
        const auth = await authorizeAdminRequest(request, bindings);
        if (!('admin' in auth)) throw new HttpError(auth.status, auth.status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN');
        const url = new URL(request.url);
        const match = url.pathname.match(/^\/api\/admin\/collection-sets(?:\/([1-9][0-9]*)(\/members)?)?\/?$/);
        if (!match || (match[1] && !Number.isSafeInteger(Number(match[1])))) throw new HttpError(404, 'NOT_FOUND');
        const id = match[1] ? Number(match[1]) : null;
        if (!bindings.DB) throw new HttpError(503, 'DATABASE_UNAVAILABLE');
        if (id === null && request.method === 'GET') {
            const data = await readCollectionSets(bindings.DB, { archived: url.searchParams.get('archived') === '1' });
            return response(200, { success: true, data });
        }
        const allowedMethod = id === null ? request.method === 'POST' : match[2]
            ? ['POST', 'PATCH'].includes(request.method) : request.method === 'PATCH';
        if (!allowedMethod) throw new HttpError(405, 'METHOD_NOT_ALLOWED');
        if (request.headers.get('Origin') !== url.origin || request.headers.get('X-NotBGG-Request') !== '1'
            || !['same-origin', 'none', null].includes(request.headers.get('Sec-Fetch-Site'))) {
            throw new HttpError(403, 'ORIGIN_REJECTED');
        }
        await requireAdminWriteLimit(bindings, auth.admin.subject);
        const body = await readJson(request);
        const actions = id === null ? ['create'] : !match[2] ? ['update', 'move', 'reorder', 'archive', 'restore', 'alternative_save', 'alternative_delete']
            : request.method === 'POST' ? ['member_add'] : ['member_remove', 'member_reorder', 'member_move', 'member_role'];
        if (!actions.includes(body.action as string)) throw new HttpError(400, 'INVALID_ACTION');
        const data = await writeCollectionSet(bindings.DB, id, auth.admin.subject, request.headers.get('Idempotency-Key'), body);
        return response(request.method === 'POST' && !data.replayed ? 201 : 200, { success: true, data });
    } catch (error) {
        if (error instanceof HttpError && error.status < 500) {
            return response(error.status, { success: false, error: { code: error.code,
                ...(error instanceof SetMemberElsewhere ? { set: error.set } : {}) } });
        }
        console.error('Collection sets unavailable', error instanceof Error ? error.name : 'Unknown error');
        return response(503, { success: false, error: { code: error instanceof HttpError ? error.code : 'SERVICE_UNAVAILABLE' } });
    }
}
