import { redirect } from '@sveltejs/kit';
export const prerender = true;
export const GET = () => redirect(308, '/account/help');
