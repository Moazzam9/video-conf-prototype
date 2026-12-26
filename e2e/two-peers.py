"""Two-context Playwright E2E test against the local video conferencing app.

Launches two isolated browser contexts using installed Google Chrome with
fake media devices, joins the same room, asserts each context renders 2 video
elements with non-zero dimensions, and captures a screenshot to
e2e/two-peers.png.

Usage:
    python e2e/two-peers.py --web-url http://localhost:5173 --room e2e-pw
"""

import argparse
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

CHROME_PATH = r"C:\Program Files\Google\Chrome\Application\chrome.exe"


def join_room(page, display_name: str, room_id: str) -> None:
    page.locator("input").nth(0).fill(display_name)
    page.locator("input").nth(1).fill(room_id)
    page.locator('button[type="submit"]').click()


def wait_for_two_playing_videos(page, timeout_s: float = 20.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        dims = page.evaluate(
            """() => Array.from(document.querySelectorAll('.video-tile video')).map(v => ({
                w: v.videoWidth,
                h: v.videoHeight
            }))"""
        )
        if len(dims) == 2 and all(d["w"] > 0 and d["h"] > 0 for d in dims):
            return dims
        time.sleep(0.25)
    raise TimeoutError(f"Timed out waiting for 2 playing videos; last state: {dims}")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--web-url", default="http://localhost:5173")
    parser.add_argument("--room", default="e2e-playwright")
    parser.add_argument("--screenshot", default="e2e/two-peers.png")
    args = parser.parse_args()

    out_path = Path(args.screenshot)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    console_errors: list[str] = []

    with sync_playwright() as p:
        launch_kwargs = {
            "headless": True,
            "args": [
                "--use-fake-device-for-media-stream",
                "--use-fake-ui-for-media-stream",
                "--autoplay-policy=no-user-gesture-required",
                "--no-sandbox",
                "--disable-gpu",
            ],
        }
        if Path(CHROME_PATH).exists():
            launch_kwargs["executable_path"] = CHROME_PATH

        browser = p.chromium.launch(**launch_kwargs)
        ctx1 = browser.new_context(permissions=["camera", "microphone"])
        ctx2 = browser.new_context(permissions=["camera", "microphone"])
        p1 = ctx1.new_page()
        p2 = ctx2.new_page()

        p1.on("console", lambda msg: console_errors.append(f"p1: {msg.text}") if msg.type == "error" else None)
        p2.on("console", lambda msg: console_errors.append(f"p2: {msg.text}") if msg.type == "error" else None)

        p1.goto(args.web_url, wait_until="networkidle")
        p2.goto(args.web_url, wait_until="networkidle")

        join_room(p1, "PW-Alice", args.room)
        join_room(p2, "PW-Bob", args.room)

        dims1 = wait_for_two_playing_videos(p1)
        dims2 = wait_for_two_playing_videos(p2)

        # Wait briefly for StatsPanel to populate a sample before screenshot
        time.sleep(3.0)
        p1.screenshot(path=str(out_path), full_page=True)

        ctx1.close()
        ctx2.close()
        browser.close()

    print(f"[PASS] Context 1 video dims: {dims1}")
    print(f"[PASS] Context 2 video dims: {dims2}")
    print(f"[PASS] Screenshot saved: {out_path}")
    if console_errors:
        print(f"[FAIL] Console errors: {console_errors}")
        return 1
    print("[PASS] Zero console errors across both Playwright contexts")
    return 0


if __name__ == "__main__":
    sys.exit(main())
