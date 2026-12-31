---
name: lakar
description: Design UI on the Lakar canvas through the Lakar MCP tools. Use when the user asks to design, mock up, or lay out a screen, landing page, mobile app, dashboard, or component "with Lakar" or "in Lakar", or wants to change, review, or export a Lakar file.
---

# Designing with Lakar

Lakar is a design canvas that runs in the user's Lakar workspace. You draw on it with the tools of the `lakar` MCP server. The user watches the canvas grow live in their browser.

## Use the Lakar tools

- Do the design work with the `lakar` MCP tools (`read_skill`, `open_doc`, `execute`, `screenshot`, `export`, and the rest). Do not write HTML, CSS, or image files on disk as a stand-in for the design.
- Before the first drawing call in a session, call `read_skill` with `name: "design-process"`, then `read_skill` for `core` and the other skills it lists. The server's instructions and these skills hold the full procedure; follow them rather than improvising.
- Call `status` when you are unsure whether the server is reachable, and `list_documents` to find an existing file the user mentions.

## Don't open the app yourself

The workspace runs in the cloud, so there is nothing to launch or install. Don't try to start a local app, run `lakard`, or open a browser to drive the canvas. `open_doc` opens or creates the file for you.

## Share the file link

After you change a design, give the user the file link the Lakar tools return so they can watch and edit it. Use that exact link; don't build links by hand.

## Stay on Lakar

If a Lakar tool fails, tell the user what failed and what you tried. Don't quietly switch to another design tool, another MCP server, or hand-written code to finish the job. Ask the user first.

## Sign-in problems

If a tool call fails because the server needs authentication (401, "unauthorized", "sign in required", or an expired session), start your client's own sign-in flow for the `lakar` server, for example `/mcp` in Claude Code or `codex mcp login lakar` in Codex, then retry the call. Never ask the user to paste a password or token into the chat.
