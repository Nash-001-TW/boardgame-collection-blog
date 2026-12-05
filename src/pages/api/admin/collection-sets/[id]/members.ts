import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { handleCollectionSetsRequest } from '../../../../../lib/collection-sets-api';
import type { NotBggAdminBindings } from '../../../../../lib/notbgg-admin-api';

export const prerender = false;
export const ALL: APIRoute = ({ request }) => handleCollectionSetsRequest(request, env as unknown as NotBggAdminBindings);
