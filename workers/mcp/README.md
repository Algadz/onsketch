# mcp.onsketch.io

A Cloudflare Worker that gives the OnSketch MCP server (the Supabase Edge
Function in `supabase/functions/mcp`) its own address,
`https://mcp.onsketch.io`, with the OnSketch icon.

It forwards every request to the function and says which address was used
(`x-mcp-public-url`); the function only believes addresses on its list
(`https://mcp.onsketch.io`, plus the `MCP_PUBLIC_URLS` secret, comma
separated), so the OAuth metadata names the address the client connected
to. The old address (`…supabase.co/functions/v1/mcp`) keeps working.

Deploy (onsketch.io's DNS must be on Cloudflare):

    cd workers/mcp && npx wrangler deploy

or paste `worker.js` into a new Worker in the Cloudflare dashboard and add
the custom domain `mcp.onsketch.io` (Settings → Domains & Routes).
