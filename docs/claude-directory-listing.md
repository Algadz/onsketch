# OnSketch: Claude Connectors Directory listing (draft)

Portal: https://claude.ai/directory/manage → Submit new → MCP connector.
Paste each block into the matching step. Lengths are checked under the
portal's limits.

## 1. Connection

- **Server URL:** `https://mcp.onsketch.io` (universal: the same for every user)

## 2. Tools

The portal syncs them from the server. All 7 have a title and read-only /
destructive hints:

| Tool | Title | Read-only | Destructive |
|---|---|---|---|
| create_sketch | Create a sketch | no | no |
| edit_sketch | Change part of a sketch | no | yes |
| update_sketch | Replace a sketch | no | yes |
| check_sketch | Check a sketch or mechanism | yes | no |
| get_sketch | Read a sketch | yes | no |
| export_sketch | Export a sketch | yes | no |
| list_sketches | List my sketches | yes | no |

## 3. Listing

**Name** (≤ 100)

> OnSketch

**One-liner** (≤ 200)

> Draw dimensioned, parametric 2D sketches and working mechanisms in your OnSketch account, then open them in the browser to edit, animate and export.

**Description** (≤ 2,000)

> OnSketch is a parametric 2D sketcher that runs in the browser (onsketch.io). With this connector, Claude turns an idea into a real sketch in your OnSketch account and gives you a link to open and edit it.
>
> Sketches are exact CAD geometry, not pictures: lines, arcs, circles, ellipses, Bézier curves and curves from formulas, held by relations (parallel, tangent, concentric, focus…) and dimensions you can change later. Variables and formulas make a design resize from one number, and sliders drive mechanisms: linkages, cranks, sliders, orbits. Claude can check a mechanism over its whole range before saving, and sees where it would jam or flip.
>
> The drawing side makes it read like a concept sketch: colour fills, labels, callouts, arrows, highlights and pictures, attached to the geometry so they follow when a dimension changes.
>
> Claude sees a picture of each result, can read and change your existing sketches by name, and can export them as PNG, SVG or DXF. You get a link to every sketch: open it in OnSketch to drag, change dimensions, animate sliders, or export to SVG, PNG, PDF or DXF for laser cutting, CNC and CAD.
>
> What it can do: create, read, edit and replace sketches, check them, export them, and list them. It can't delete sketches, change whether they are public, or touch your profile.
>
> Sign in with your OnSketch account (free) when you connect.

**Categories** (1–5): Design · Productivity · Education (pick the closest offered)

**Icon:** `https://onsketch.io/icon-512.png` (512 × 512 PNG; also in the
repository as `icon-512.png`).

**Documentation URL:** https://onsketch.io/ai/

**Privacy policy URL:** https://onsketch.io/privacy/

**Support contact:** support@onsketch.io (create the alias in ImprovMX first)

**Allowed link URIs** (optional, avoids the "Open external link" prompt):
`https://onsketch.io`

**Slug** (permanent): `onsketch`

## 4. Use cases

1. **Flip-up drawer front.** "Design a four-bar linkage that lifts a 400 mm drawer front up and over the cabinet top, with a slider for the opening angle, and check it never hits the cabinet." Claude draws the cabinet, the front and the two links as a dimensioned mechanism, sweeps the opening and reports any jam or collision. In OnSketch you drag the slider to watch it open, then change a pivot position and the whole mechanism follows.
2. **Folding car roof.** "Sketch a three-panel Z-fold hardtop that stows behind the seats, driven by one slider." Claude links the panels with hinges and links, checks the fold from closed to stowed, and paints the car body and motion paths around the mechanism, so the result reads like a concept drawing that really moves.
3. **Automaton toy.** "Make a running cat automaton: a crank turned by a slider drives the legs through linkages; show the path of each paw." Claude builds the cranks and links, traces the paw paths over a full turn and adds the cat's body as artwork attached to the mechanism, which moves with it.
4. **Machine arm.** "Draw an excavator arm with boom, stick and bucket, each driven by its own slider, digging below ground level." Claude builds a three-slider mechanism to real proportions, checks its reach, and the user explores the motion by dragging.
5. **Part for the workshop.** "Draw a 60 × 40 mm mounting plate with four Ø5 holes 6 mm from the corners, make the width a variable, and give me a DXF." Claude creates the fully dimensioned part, makes it resize from one number, and exports a real-size DXF for laser cutting or CNC.

## 5. Company

- **Company name:** OnSketch
- **Website:** https://onsketch.io
- **Primary contact:** your own name and email

## 6. Authentication

- **Type:** OAuth 2.0 with Dynamic Client Registration (`oauth_dcr`)
- **Authorization server:** Supabase Auth (`https://rwmzpzaqijgdfsjmpqbd.supabase.co/auth/v1`), PKCE S256, refresh tokens (`offline_access`)
- **Flow:** the user signs in to OnSketch (email link or Google) and approves the assistant on OnSketch's consent page (`https://onsketch.io/oauth/consent/`)
- **Scopes:** `openid email profile offline_access`

## 7. Data handling

> **What the connector accesses:** only the signed-in user's own OnSketch sketches (and public sketches by link, read-only). Tools create, read, change and list sketches; they cannot delete sketches, change their visibility, or touch the user's profile, likes or plan.
>
> **What is stored:** sketches the assistant creates or edits are saved in the user's OnSketch account (Supabase, London, UK), like sketches drawn by hand, until the user deletes them. With each sketch we also keep the sketch description the assistant sent, so it can read it back exactly. We don't store the user's prompts or conversations; the connector never reads Claude's memory, chat history or files.
>
> **Third parties:** Supabase (database and sign-in). Pictures returned to Claude are rendered on our server. No advertising, no selling of data.
>
> **Access control:** every call carries the user's OAuth token; the database's row-level security limits each call to that user's sketches.
>
> **Disconnecting:** removing the connector in Claude's settings stops access.
>
> Privacy policy: https://onsketch.io/privacy/

## 8. Test & launch

Before submitting, connect `https://mcp.onsketch.io` as a custom connector
and run every tool once (create, edit, update, check, get, export, list).

The directory policy asks for "a standard testing account with sample
data". OnSketch has one: `review@onsketch.io`, which signs in with a
password (sign-in screen → "Sign in with a password"; other accounts use
Google or an email code). It is on Pro and holds sample sketches. Send its
password by email only when a reviewer asks for it, never in the portal.
Suggested note for reviewers:

> Test account available on request (email and password). At the OnSketch
> sign-in screen choose "Sign in with a password". You can also sign up
> with Google or any email address (a one-time code is sent).

## 8b. Reviewer test guide

Paste this in the portal's testing-instructions / notes field (shorten if
there is a limit), and send it again with the password when a reviewer
asks for the account.

> **What to look for.** OnSketch turns a plain-language request into a real,
> editable CAD sketch: Claude writes the geometry, relations and dimensions
> through the connector, OnSketch's solver checks them, and the result is
> saved in the user's account with a link and a picture. Nothing is drawn by
> hand: every sketch below comes from a prompt in Claude.
>
> **Setup (2 min).** Add the connector `https://mcp.onsketch.io`, click
> Connect, and at the OnSketch sign-in screen choose "Sign in with a
> password" with the test account (or sign up with Google / any email).
> Approve OnSketch on the consent page.
>
> **Prompt to CAD (5 min).** In a new chat with the connector on, try:
> 1. "In OnSketch, draw a 60 × 40 mm mounting plate with four Ø5 holes 6 mm
>    from the corners. Colour it light blue." → Claude calls create_sketch
>    and replies with a picture and a link. Open the link: it is a
>    dimensioned sketch; double-click a dimension (e.g. 60) and change it,
>    and the plate, holes and colour follow.
> 2. "Make a crank and slider with a 10 mm crank and a 25 mm rod, with a
>    slider for the crank angle, and check it turns all the way round." →
>    Claude calls check_sketch (sweeps 0–360°), then create_sketch. In
>    OnSketch, drag the "Crank angle" slider: the mechanism moves.
> 3. "In that plate, make the holes 6 mm and give me a DXF." → edit_sketch
>    then export_sketch.
>
> **Existing sketches.** The account already holds four sample sketches
> (Mounting plate, Crank and slider, Planet orbit, Curves from formulas),
> made in the connector's format, so reading and editing can be tried at
> once: "List my OnSketch sketches", "What are the dimensions of Planet
> orbit?", "In Crank and slider, make the rod 30 mm".
>
> **Limits by design.** The connector cannot delete sketches, change their
> visibility, or touch the profile or plan. The test account is on Pro, so
> sketches are private and unlimited.

## 9. Compliance

Accept the Anthropic Software Directory Terms
(https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms)
and Policy
(https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy).
