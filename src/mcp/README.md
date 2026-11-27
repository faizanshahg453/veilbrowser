# Anti Detect Browser — MCP Server

Connect your Anti Detect Browser to any MCP-compatible AI Agent (Claude Desktop, Cursor, Antigravity, VS Code Copilot, Windsurf, etc.) so the agent can manage isolated profiles, proxies, cookies, and automate real browser tasks over Chrome DevTools Protocol (CDP).

## How It Works

- **GUI Sync Mode (Auto)**: When the Anti Detect Browser desktop app is open, the MCP server automatically connects to its `LocalApiServer` (`http://127.0.0.1:45777` using the token in `data/settings.json`), keeping the UI in sync.
- **Standalone Mode (Auto)**: When the desktop app is closed, the MCP server automatically loads `ProfileStore` and `BrowserLauncher` directly from `data/` so AI agents can still launch profiles and automate tasks headless/independently.

## Client Configuration

Add the following to your AI client's MCP configuration file (e.g. `claude_desktop_config.json`, `.cursor/mcp.json`, or Antigravity `mcp_config.json`):

```json
{
  "mcpServers": {
    "anti-detect-browser": {
      "command": "node",
      "args": ["d:/Anti Detect Browser/src/mcp/server.js"]
    }
  }
}
```

### Optional Environment Variables

| Variable | Description |
| --- | --- |
| `ADB_DATA_DIR` | Custom path to the `data` directory (defaults to `<repo>/data`) |
| `ADB_API_URL` | Override LocalApiServer URL (e.g. `http://127.0.0.1:45777`) |
| `ADB_API_TOKEN` | Override LocalApiServer auth token |

## Available Tools (35)

### Profile, Folder, Proxy & Cookie Management
- `list_profiles` — Search/filter/paginate profiles and see running/CDP status
- `get_profile` — Inspect full profile fingerprint, proxy, notes, and running info
- `create_profile` — Create a new isolated profile (OS preset, proxy, `autoMatchProxy`)
- `update_profile` — Update profile name, proxy, folder, tags, notes, `startUrl`
- `delete_profile` — Stop if running and move profile to Trash
- `launch_profile` — Launch profile with fingerprint + proxy bridge + CDP enabled
- `stop_profile` — Stop a running profile
- `list_running_profiles` — List active profiles with PIDs, proxy ports, and CDP ports
- `list_folders` / `create_folder` / `delete_folder` — Manage profile folders
- `get_cookies` / `set_cookies` — Export or inject cookies via CDP
- `list_proxies` / `check_proxy` — List saved proxies or test IP/geo/latency

### High-Level Automation Runners
- `publish_post` — Auto-publish text, image, carousel, or video posts across all 37 platforms
- `run_auto_dm` — Scan engagement triggers (`follow`, `like`, `comment`, `share`, `retweet`) & send deduplicated lead-magnet DMs
- `get_dm_history` — Read deduplicated Auto-DM history
- `run_warmup` — Run natural browsing warm-up across profiles
- `run_auto_login_file` — Import & auto-login account batches from a local `.txt` or `.json` file path
- `get_automation_status` — Live status across Warm-Up, Auto-Login, Auto-Publish, and Auto-DM

### Browser Automation (CDP)
- `browser_list_tabs` / `browser_new_tab` / `browser_close_tab`
- `browser_navigate` (`goto`, `back`, `forward`, `reload`)
- `browser_get_page_info` (URL, title, readable text, interactive elements with CSS selectors & coordinates)
- `browser_click` (by CSS selector, visible text, or `(x, y)` coordinates)
- `browser_type` (focus, optional clear, Unicode/React-safe `Input.insertText`, optional Enter)
- `browser_press_key` (`Enter`, `Tab`, `Escape`, shortcuts with modifiers)
- `browser_select_option` (select `<select>` option by value or label)
- `browser_scroll` (up, down, top, bottom)
- `browser_wait_for` (CSS selector, text, or delay)
- `browser_evaluate` (run JS in page context)
- `browser_screenshot` (PNG screenshot returned as an MCP image block)
- `browser_upload_files` (upload video, image, or carousel files via `DOM.setFileInputFiles`)
