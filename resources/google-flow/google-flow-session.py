# The Google session of gflow-cli's Chrome profile, for Atelier's Google Flow connector
# (src/main/google-flow-connector-service.ts). It runs with the Python of gflow's own environment,
# which has Playwright and gflow_cli:
#
#   python -I google-flow-session.py signin PROFILE_DIR
#   python -I google-flow-session.py status PROFILE_DIR
#   python -I google-flow-session.py page PROFILE_DIR
#
# `signin` is `gflow auth login --browser chrome` with a remote screen: it starts the same system
# Chrome on the same profile with the same launch settings (gflow's `login_launch_kwargs`), visible
# on the host's private display, and opens Flow. The owner signs in through Atelier's live view: this
# process streams the page's frames and dispatches the owner's pointer and keys, as Atelier's own
# browser does for a takeover. So the whole session (cookies, storage, Flow's own app state) is made
# by gflow's Chrome itself and stays in its profile; nothing is copied from another browser.
#
# The protocol is JSON lines. Atelier sends on stdin:
#   {"type": "view", "width": W, "height": H}   start the frames at this page size
#   {"type": "stop"}                             stop the frames
#   {"type": "cdp", "method": M, "params": P}    one input command (Input.*)
#   {"type": "close"}                            close Chrome (its cookies are written) and check
# and reads on stdout:
#   {"type": "frame", "data": base64 jpeg, "width": W, "height": H}
#   {"type": "ready"}            Google and Flow are signed in: Flow shows its app, not its public page
#   {"type": "closed", "outcome": ..., "authenticated": bool, "email": str|null}
# An end of stdin closes Chrome with no check.
#
# `page` is the same window for another Google sign-in, such as the Gemini CLI's: Google refuses its
# sign-in in Atelier's own browser, so it opens in this Chrome on a new, empty profile. Before
# anything else, Atelier sends {"type": "open", "url": URL} on stdin: the page is never on the
# command line, where other processes can read it. The window sends {"type": "ready"} when the page
# reached the sign-in's loopback address on this computer (the CLI has its answer); Atelier then
# ends stdin, and Chrome closes with no check.
#
# `status` asks Flow whether the profile's session works (gflow's own check: no credits) and prints
# one JSON object: {"outcome": ..., "authenticated": bool, "email": str|null}.
# No cookie value is ever printed.
import asyncio
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

# gflow's library logs go to stdout when no CLI configured them: send everything but the answer to stderr.
ANSWER = sys.stdout
sys.stdout = sys.stderr

FLOW_URL = "https://labs.google/fx/tools/flow?hl=en"
READY_CHECKS = 3


def emit(value):
    ANSWER.write(json.dumps(value) + "\n")
    ANSWER.flush()


async def check(profile_dir):
    from gflow_cli.auth import verification

    result = await verification.verify_flow_profile(profile_dir, source="status")
    email = result.user_email if result.authenticated else None
    if result.authenticated:
        verification.record_account(profile_dir, email)
    return {"outcome": str(result.outcome.value), "authenticated": bool(result.authenticated), "email": email}


def signed_in(cookies, url):
    """Google's and Flow's session cookies are there, and the tab shows Flow's app, not its public page."""
    names = {(cookie["name"], cookie["domain"].lstrip(".")) for cookie in cookies}
    google = any(name == "SAPISID" and domain.endswith("google.com") for name, domain in names)
    flow = any(name in ("OSID", "__Secure-OSID") and domain == "flow.google.com" for name, domain in names) or any(
        name == "__Secure-next-auth.session-token" and domain.endswith("labs.google") for name, domain in names
    )
    parts = urlsplit(url)
    app = (parts.hostname == "flow.google.com" and not parts.path.startswith("/about")) or (
        parts.hostname == "labs.google" and parts.path.startswith("/fx/") and "/about" not in parts.path
    )
    return google and flow and app


async def read_lines(queue):
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    while True:
        line = await reader.readline()
        if not line:
            await queue.put(None)
            return
        try:
            await queue.put(json.loads(line))
        except ValueError:
            continue


def loopback(url):
    """The sign-in page sent the browser back to a CLI's listener on this computer."""
    parts = urlsplit(url)
    return parts.scheme == "http" and parts.hostname in ("127.0.0.1", "localhost", "::1")


async def signin(profile_dir, page_mode=False):
    from gflow_cli.auth.internal_chromium import login_launch_kwargs
    from playwright.async_api import async_playwright

    profile_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    queue = asyncio.Queue()
    reader = asyncio.create_task(read_lines(queue))
    start_url = FLOW_URL
    if page_mode:
        first = await queue.get()
        url = first.get("url") if isinstance(first, dict) and first.get("type") == "open" else None
        parts = urlsplit(url) if isinstance(url, str) else None
        google = parts is not None and parts.scheme == "https" and parts.hostname == "accounts.google.com"
        # A page of this computer too: the check of the window itself (sign-in-window-passkey-e2e).
        if not google and (parts is None or not loopback(url)):
            reader.cancel()
            return None
        start_url = url
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            **login_launch_kwargs(profile_dir, headless=False, channel="chrome")
        )
        state = {"page": context.pages[0] if context.pages else await context.new_page(), "cdp": None, "view": None}
        passkey_sessions = []

        async def no_passkey_prompt(page):
            """Chrome's own passkey and security-key dialog is browser UI: the frames never show it, and
            it is modal, so the owner's clicks and keys go nowhere while it is open. Each page gets
            WebAuthn with no UI and one empty virtual authenticator, so a passkey request fails at once
            and Google offers its other ways in ("Try another way", the password)."""
            try:
                cdp = await context.new_cdp_session(page)
                await cdp.send("WebAuthn.enable", {"enableUI": False})
                await cdp.send(
                    "WebAuthn.addVirtualAuthenticator",
                    {
                        "options": {
                            "protocol": "ctap2",
                            "transport": "internal",
                            "hasResidentKey": True,
                            "hasUserVerification": True,
                            "isUserVerified": False,
                            "automaticPresenceSimulation": True,
                        }
                    },
                )
                passkey_sessions.append(cdp)
            except Exception:  # noqa: BLE001 - a page that went away
                pass

        async def on_frame(cdp, frame):
            try:
                await cdp.send("Page.screencastFrameAck", {"sessionId": frame["sessionId"]})
            except Exception:  # noqa: BLE001 - a frame of a page that went away
                return
            if state["cdp"] is not cdp:
                return
            meta = frame.get("metadata") or {}
            emit(
                {
                    "type": "frame",
                    "data": frame["data"],
                    "width": round(meta.get("deviceWidth") or 0),
                    "height": round(meta.get("deviceHeight") or 0),
                }
            )

        async def watch(page):
            """Streams `page`: the sign-in's own tab, or the popup it opened while that is open."""
            old = state["cdp"]
            state["cdp"] = None
            if old is not None:
                try:
                    await old.send("Page.stopScreencast")
                    await old.detach()
                except Exception:  # noqa: BLE001
                    pass
            state["page"] = page
            if state["view"] is None or page.is_closed():
                return
            cdp = await context.new_cdp_session(page)
            cdp.on("Page.screencastFrame", lambda frame: asyncio.ensure_future(on_frame(cdp, frame)))
            width, height = state["view"]
            await cdp.send(
                "Emulation.setDeviceMetricsOverride",
                {"width": width, "height": height, "deviceScaleFactor": 1, "mobile": False},
            )
            state["cdp"] = cdp
            await cdp.send(
                "Page.startScreencast",
                {"format": "jpeg", "quality": 70, "maxWidth": 1600, "maxHeight": 1600, "everyNthFrame": 1},
            )

        def on_page(page):
            asyncio.ensure_future(no_passkey_prompt(page))
            asyncio.ensure_future(watch(page))

            def back(_page=page):
                if state["page"] is _page:
                    rest = [other for other in context.pages if not other.is_closed()]
                    if rest:
                        asyncio.ensure_future(watch(rest[-1]))

            page.on("close", lambda _p: back())

        context.on("page", on_page)
        await no_passkey_prompt(state["page"])
        await state["page"].goto(start_url, wait_until="domcontentloaded")

        from gflow_cli.api.transports.migrated_composer import NEW_PROJECT_BUTTON

        async def app_shown(page):
            """gflow's own proof of a signed-in Flow: the app's project button, on flow.google.com itself."""
            parts = urlsplit(page.url)
            if parts.hostname != "flow.google.com" or parts.path.startswith("/about"):
                return parts.hostname == "labs.google" and parts.path.startswith("/fx/") and "/about" not in parts.path
            try:
                return await page.locator(NEW_PROJECT_BUTTON).first.is_visible()
            except Exception:  # noqa: BLE001 - the page is moving
                return False

        async def watch_page():
            """Another sign-in's page: ready once any tab reached the loopback address."""
            while True:
                await asyncio.sleep(0.5)
                try:
                    if any(loopback(page.url) for page in context.pages if not page.is_closed()):
                        emit({"type": "ready"})
                        return
                except Exception:  # noqa: BLE001 - Chrome is closing
                    return

        async def watch_sign_in():
            seen = 0
            while True:
                await asyncio.sleep(2)
                try:
                    pages = [page for page in context.pages if not page.is_closed()]
                    page = pages[0] if pages else None
                    ok = page is not None and signed_in(await context.cookies(), page.url) and await app_shown(page)
                    seen = seen + 1 if ok else 0
                except Exception:  # noqa: BLE001 - Chrome is closing
                    return
                if seen == READY_CHECKS:
                    emit({"type": "ready"})

        watcher = asyncio.create_task(watch_page() if page_mode else watch_sign_in())
        check_after = False
        while True:
            message = await queue.get()
            if message is None:
                break
            kind = message.get("type")
            if kind == "close":
                check_after = True
                break
            if kind == "view":
                state["view"] = (max(320, int(message.get("width") or 1280)), max(320, int(message.get("height") or 800)))
                await watch(state["page"])
            elif kind == "stop":
                state["view"] = None
                await watch(state["page"])
            elif kind == "cdp" and state["cdp"] is not None and str(message.get("method", "")).startswith("Input."):
                try:
                    await state["cdp"].send(message["method"], message.get("params") or {})
                except Exception:  # noqa: BLE001 - one input that the page did not take
                    pass
        watcher.cancel()
        reader.cancel()
        # Closing the context closes Chrome the way gflow's login does, and Chrome writes its cookies.
        await context.close()
    if not check_after or page_mode:
        return None
    (profile_dir / ".gflow_browser_strategy").write_text("chrome", encoding="utf-8")
    return await check(profile_dir)


def main():
    if len(sys.argv) != 3 or sys.argv[1] not in ("signin", "status", "page"):
        emit({"outcome": "usage", "authenticated": False, "email": None})
        return 2
    profile_dir = Path(sys.argv[2])
    try:
        if sys.argv[1] == "page":
            asyncio.run(signin(profile_dir, page_mode=True))
            return 0
        if sys.argv[1] == "signin":
            result = asyncio.run(signin(profile_dir))
            if result is None:
                return 0
            emit({"type": "closed", **result})
            return 0 if result["authenticated"] else 1
        if not (profile_dir / ".gflow_browser_strategy").exists():
            emit({"outcome": "no_session", "authenticated": False, "email": None})
            return 1
        result = asyncio.run(check(profile_dir))
    except Exception as error:  # noqa: BLE001 - one plain answer for the host
        emit({"type": "closed", "outcome": "error", "authenticated": False, "email": None, "error": type(error).__name__})
        return 1
    emit(result)
    return 0 if result["authenticated"] else 1


if __name__ == "__main__":
    sys.exit(main())
