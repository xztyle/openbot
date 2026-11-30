# The Google session of gflow-cli's Chrome profile, for Atelier's Google Flow connector
# (src/backend/google-flow/google-flow-account.ts). It runs with the Python of gflow's own
# environment, which has Playwright and gflow_cli:
#
#   python -I google-flow-session.py import PROFILE_DIR COOKIES_FILE
#   python -I google-flow-session.py status PROFILE_DIR
#
# `import` puts the cookies of a finished Google and Flow sign-in into the profile with the system
# Chrome that gflow uses, so Chrome stores them itself, marks the profile as a Chrome profile, and
# then checks it as `status` does. The owner signs in on a private page of Atelier's own browser
# (its live view), because the live view shows only Atelier's own pages, not gflow's Chrome window.
# The cookies file is removed as soon as it is read.
#
# `status` asks Flow whether the profile's session works (gflow's own check: no credits) and prints
# one JSON object: {"outcome": ..., "authenticated": bool, "email": str|null}. Nothing else is
# printed on stdout, and no cookie value is ever printed.
import asyncio
import json
import os
import sys
import time
from pathlib import Path


# gflow's library logs go to stdout when no CLI configured them: send everything but the answer to stderr.
SESSION_DAYS = 30
ANSWER = sys.stdout
sys.stdout = sys.stderr


def emit(value):
    ANSWER.write(json.dumps(value))
    ANSWER.flush()


def cookie_for_playwright(raw):
    cookie = {
        "name": str(raw["name"]),
        "value": str(raw["value"]),
        "domain": str(raw["domain"]),
        "path": str(raw.get("path") or "/"),
        "secure": bool(raw.get("secure")),
        "httpOnly": bool(raw.get("httpOnly")),
    }
    same_site = raw.get("sameSite")
    if same_site in ("Strict", "Lax", "None"):
        cookie["sameSite"] = same_site
    expires = raw.get("expires")
    # A session cookie (no expiry) lives only while one browser runs: Chrome drops it when the import
    # closes, and Flow's own app session is one. It gets 30 days here; Google and Flow renew their
    # cookies on each visit, as `gflow auth renew` does.
    cookie["expires"] = float(expires) if isinstance(expires, (int, float)) and expires > 0 else time.time() + SESSION_DAYS * 86400
    return cookie


async def check(profile_dir):
    from gflow_cli.auth import verification

    result = await verification.verify_flow_profile(profile_dir, source="status")
    email = result.user_email if result.authenticated else None
    if result.authenticated:
        verification.record_account(profile_dir, email)
    return {"outcome": str(result.outcome.value), "authenticated": bool(result.authenticated), "email": email}


async def import_cookies(profile_dir, cookies_file):
    from gflow_cli.auth.internal_chromium import login_launch_kwargs
    from playwright.async_api import async_playwright

    try:
        cookies = [cookie_for_playwright(raw) for raw in json.loads(Path(cookies_file).read_text("utf-8"))]
    finally:
        try:
            os.unlink(cookies_file)
        except OSError:
            pass
    profile_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    async with async_playwright() as playwright:
        context = await playwright.chromium.launch_persistent_context(
            **login_launch_kwargs(profile_dir, headless=True, channel="chrome")
        )
        try:
            await context.clear_cookies()
            await context.add_cookies(cookies)
        finally:
            await context.close()
        # What Chrome kept on disk, read by a new launch: the count the next gflow run will see.
        context = await playwright.chromium.launch_persistent_context(
            **login_launch_kwargs(profile_dir, headless=True, channel="chrome")
        )
        try:
            kept = len(await context.cookies())
        finally:
            await context.close()
    (profile_dir / ".gflow_browser_strategy").write_text("chrome", encoding="utf-8")
    result = await check(profile_dir)
    result["given"] = len(cookies)
    result["kept"] = kept
    return result


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ("import", "status"):
        emit({"outcome": "usage", "authenticated": False, "email": None})
        return 2
    profile_dir = Path(sys.argv[2])
    try:
        if sys.argv[1] == "import":
            if len(sys.argv) != 4:
                emit({"outcome": "usage", "authenticated": False, "email": None})
                return 2
            result = asyncio.run(import_cookies(profile_dir, sys.argv[3]))
        else:
            if not (profile_dir / ".gflow_browser_strategy").exists():
                emit({"outcome": "no_session", "authenticated": False, "email": None})
                return 1
            result = asyncio.run(check(profile_dir))
    except Exception as error:  # noqa: BLE001 - one plain answer for the host
        emit({"outcome": "error", "authenticated": False, "email": None, "error": type(error).__name__})
        return 1
    emit(result)
    return 0 if result["authenticated"] else 1


if __name__ == "__main__":
    sys.exit(main())
