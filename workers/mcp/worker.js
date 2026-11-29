/* OnSketch MCP address: https://mcp.onsketch.io
   A Cloudflare Worker in front of the Supabase Edge Function that is the
   MCP server (supabase/functions/mcp). It forwards every request as it
   is, streaming, and tells the function which address was used
   (x-mcp-public-url), so the OAuth metadata names mcp.onsketch.io.

   Also, on this address:
   - /favicon.ico, /favicon.svg, /apple-touch-icon.png: the OnSketch icons
     (Claude and ChatGPT show the connector with its domain's icon);
   - /.well-known/oauth-authorization-server and openid-configuration:
     Supabase Auth's metadata, for clients that look for it on the MCP
     host (older MCP versions) instead of following the resource metadata;
   - a browser opening the address is sent to the setup page.
*/
const SUPABASE = 'https://rwmzpzaqijgdfsjmpqbd.supabase.co';
const FUNCTION = `${SUPABASE}/functions/v1/mcp`;
const SITE = 'https://onsketch.io';
const ICONS = new Set(['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png']);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (ICONS.has(path)) {
      const r = await fetch(SITE + path, { cf: { cacheTtl: 86400, cacheEverything: true } });
      return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') || 'image/x-icon', 'cache-control': 'public, max-age=86400' } });
    }
    if (path.startsWith('/.well-known/oauth-authorization-server') || path.startsWith('/.well-known/openid-configuration')) {
      const which = path.includes('openid') ? 'openid-configuration' : 'oauth-authorization-server';
      const r = await fetch(`${SUPABASE}/.well-known/${which}/auth/v1`);
      return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=3600' } });
    }
    const accept = request.headers.get('accept') || '';
    if (request.method === 'GET' && path === '/' && accept.includes('text/html') && !accept.includes('text/event-stream')) {
      return Response.redirect(`${SITE}/ai/`, 302);
    }

    // Everything else goes to the function: "/" is the MCP endpoint,
    // "/.well-known/oauth-protected-resource" its metadata.
    const target = FUNCTION + (path === '/' ? '' : path) + url.search;
    const headers = new Headers(request.headers);
    headers.set('x-mcp-public-url', url.origin);
    headers.delete('host');
    const init = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') { init.body = request.body; init.duplex = 'half'; }
    return fetch(target, init);
  },
};
