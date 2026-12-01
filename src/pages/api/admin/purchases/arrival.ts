import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { handlePurchaseAdminRequest } from '../../../../lib/purchase-admin-api';
import { readPurchaseArrival, writePurchaseArrival } from '../../../../lib/purchase-arrival';
import type { NotBggAdminBindings } from '../../../../lib/notbgg-admin-api';

export const prerender = false;
export const ALL: APIRoute = ({request}) =>
 handlePurchaseAdminRequest(request, env as unknown as NotBggAdminBindings, writePurchaseArrival, readPurchaseArrival);
