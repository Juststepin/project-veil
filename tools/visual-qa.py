#!/usr/bin/env python3
"""
Run & Observe Visual QA for Project VEIL (adapted from CCGS run-and-observe.md).

Launches the real production build (`vite preview`) in headless Chrome/Chromium via
Playwright, walks through key gameplay & perception states across Desktop (1280x800),
Mobile SE (375x667), and Mobile 14 (390x844), asserts layout & behavioral invariants,
and saves screenshot evidence into production/qa/evidence/.
"""

from __future__ import annotations

import argparse
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from playwright.sync_api import Page, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EVIDENCE_DIR = ROOT / "production" / "qa" / "evidence"


def find_chrome_binary() -> str | None:
    for name in ("google-chrome", "chromium", "chromium-browser"):
        found = shutil.which(name)
        if found:
            return found
    return None


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_for_server(url: str, timeout_s: float = 15.0) -> None:
    deadline = time.time() + timeout_s
    last_err: Exception | None = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return
        except Exception as err:  # noqa: BLE001
            last_err = err
        time.sleep(0.2)
    raise RuntimeError(f"Preview server did not become ready at {url}: {last_err}")


def assert_no_horizontal_overflow(page: Page, label: str) -> None:
    metrics = page.evaluate(
        "() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth })"
    )
    if metrics["scrollWidth"] > metrics["clientWidth"] + 1:
        raise AssertionError(
            f"[{label}] Horizontal overflow detected: scrollWidth={metrics['scrollWidth']} > clientWidth={metrics['clientWidth']}"
        )


def assert_canvas_rendered(page: Page, label: str) -> None:
    stats = page.evaluate(
        """() => {
            const canvas = document.querySelector('#game-canvas');
            if (!canvas) return { ok: false, reason: 'missing #game-canvas' };
            const rect = canvas.getBoundingClientRect();
            const ctx = canvas.getContext('2d');
            if (!ctx || rect.width <= 0 || rect.height <= 0) {
                return { ok: false, reason: 'zero-size canvas or missing 2d ctx' };
            }
            const gridSize = window.__veil?.state?.currentRoomId === 'room_abandoned_border' ? 10 : 8;
            const w = canvas.width;
            const h = canvas.height;
            const data = ctx.getImageData(0, 0, w, h).data;
            const colors = new Set();
            // Sample the center of all NxN tiles (wall, floor, obstacles, door, player, entities)
            // so sampling never aliases onto tile borders.
            for (let ty = 0; ty < gridSize; ty++) {
                for (let tx = 0; tx < gridSize; tx++) {
                    const px = Math.min(w - 1, Math.floor(((tx + 0.5) * w) / gridSize));
                    const py = Math.min(h - 1, Math.floor(((ty + 0.5) * h) / gridSize));
                    const idx = (py * w + px) * 4;
                    colors.add(`${data[idx]},${data[idx + 1]},${data[idx + 2]}`);
                }
            }
            return { ok: colors.size >= 5, distinctColors: colors.size, gridSize, width: rect.width, height: rect.height };
        }"""
    )
    if not stats.get("ok"):
        raise AssertionError(f"[{label}] Canvas appears blank or invalid: {stats}")


BORDER_LAYOUT_10X10 = [
    "##########",
    "#........#",
    "#..X..X..#",
    "#........#",
    "D....X...#",
    "#........#",
    "#..X.....#",
    "#.....XX.#",
    "#........#",
    "##########",
]


def step_in_abandoned_border_toward(page: Page, target_x: int, target_y: int) -> None:
    """Take one deterministic turn in room_abandoned_border (heal, fight adjacent hostile, or BFS move)."""
    st = page.evaluate("() => window.__veil.state")
    player = st["player"]
    px, py = player["position"]["x"], player["position"]["y"]

    if player["hp"] <= int(player["maxHp"] * 0.5) and "border_ration_pack" in st["inventory"]:
        # Click border_ration_pack chip and use it
        chip = page.locator("#inventory-list .inventory-chip", has_text="Gói Lương Khô").first
        if chip.is_visible():
            chip.click()
            use_btn = page.locator("#btn-use-border_ration_pack")
            if use_btn.is_visible() and use_btn.is_enabled():
                use_btn.click()
                return

    dirs = [
        ("ArrowUp", 0, -1),
        ("ArrowDown", 0, 1),
        ("ArrowLeft", -1, 0),
        ("ArrowRight", 1, 0),
    ]
    entities = [
        e for e in st["entities"] if e["roomId"] == "room_abandoned_border" and e["hp"] > 0
    ]

    for key, dx, dy in dirs:
        nx, ny = px + dx, py + dy
        adj_hostile = next(
            (
                e
                for e in entities
                if e["position"]["x"] == nx
                and e["position"]["y"] == ny
                and not e.get("isInteractableObject")
                and (e["faction"] == "outlaw_deserter" or e.get("provoked"))
            ),
            None,
        )
        if adj_hostile is not None:
            page.keyboard.press(key)
            return

    blocked_objects = {
        (e["position"]["x"], e["position"]["y"])
        for e in entities
        if e.get("isInteractableObject")
    }
    goal = (target_x, target_y)
    visited = {(px, py)}
    queue: list[tuple[int, int, str]] = []
    for key, dx, dy in dirs:
        nx, ny = px + dx, py + dy
        if not (0 <= nx < 10 and 0 <= ny < 10):
            continue
        ch = BORDER_LAYOUT_10X10[ny][nx]
        if (nx, ny) != goal and ch != ".":
            continue
        if (nx, ny) == goal and ch not in (".", "D"):
            continue
        if (nx, ny) in blocked_objects:
            continue
        visited.add((nx, ny))
        queue.append((nx, ny, key))

    while queue:
        cx, cy, first_key = queue.pop(0)
        if (cx, cy) == goal:
            page.keyboard.press(first_key)
            return
        for _, dx, dy in dirs:
            nx, ny = cx + dx, cy + dy
            if (nx, ny) in visited or not (0 <= nx < 10 and 0 <= ny < 10):
                continue
            ch = BORDER_LAYOUT_10X10[ny][nx]
            if (nx, ny) != goal and ch != ".":
                continue
            if (nx, ny) == goal and ch not in (".", "D"):
                continue
            if (nx, ny) in blocked_objects:
                continue
            visited.add((nx, ny))
            queue.append((nx, ny, first_key))

    page.click("#btn-wait")


def zero_turn_snapshot(page: Page) -> dict[str, object]:
    """Capture real 0-turn invariants (guard/riposte flags, player pos/hp, and alive room entities' pos/hp)."""
    return page.evaluate(
        """() => {
            const st = window.__veil.state;
            const roomId = st.currentRoomId;
            const entities = st.entities
                .filter((e) => e.roomId === roomId && e.hp > 0)
                .map((e) => ({ id: e.id, x: e.position.x, y: e.position.y, hp: e.hp }))
                .sort((a, b) => a.id.localeCompare(b.id));
            return {
                roomId,
                playerX: st.player.position.x,
                playerY: st.player.position.y,
                playerHp: st.player.hp,
                isGuardingFromWait: Boolean(st.isGuardingFromWait),
                isRiposteReady: Boolean(st.isRiposteReady),
                entities,
            };
        }"""
    )


def wait_for_hook(page: Page) -> None:
    page.wait_for_function("() => typeof window.__veil?.tileCenter === 'function'", timeout=10000)


def open_app(page: Page, url: str) -> list[str]:
    errors: list[str] = []
    page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
    page.on(
        "console",
        lambda msg: errors.append(f"console.error: {msg.text}") if msg.type == "error" else None,
    )
    page.goto(url, wait_until="networkidle")
    wait_for_hook(page)
    return errors


def with_qa_query(url: str) -> str:
    parts = urlsplit(url)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    query["qa"] = "1"
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


def without_qa_query(url: str) -> str:
    parts = urlsplit(url)
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "qa"]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


def run_qa(base_url: str, *, check_prod_guard: bool = True) -> list[str]:
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    chrome_path = find_chrome_binary()
    qa_url = with_qa_query(base_url)
    plain_url = without_qa_query(base_url)
    shots: list[str] = []

    with sync_playwright() as p:
        launch_kwargs: dict[str, object] = {"headless": True}
        if chrome_path:
            launch_kwargs["executable_path"] = chrome_path
        browser = p.chromium.launch(**launch_kwargs)

        try:
            # --- 0. Production Guard: without ?qa=1, window.__veil must remain undefined & debug button hidden ---
            if check_prod_guard:
                ctx_guard = browser.new_context(viewport={"width": 1280, "height": 800})
                page_guard = ctx_guard.new_page()
                guard_errors: list[str] = []
                page_guard.on("pageerror", lambda err: guard_errors.append(f"pageerror: {err}"))
                page_guard.on(
                    "console",
                    lambda msg: guard_errors.append(f"console.error: {msg.text}") if msg.type == "error" else None,
                )
                page_guard.goto(plain_url, wait_until="networkidle")
                page_guard.locator("#build-screen").wait_for(state="visible", timeout=10000)
                veil_type = page_guard.evaluate("() => typeof window.__veil")
                assert veil_type == "undefined", (
                    f"Security regression: expected window.__veil === undefined on {plain_url}, got '{veil_type}'"
                )
                page_guard.click("#btn-build-start")
                page_guard.locator("#gameplay-view").wait_for(state="visible", timeout=10000)
                assert page_guard.locator("#btn-debug-lucidity").is_hidden(), (
                    f"Public UI regression: expected #btn-debug-lucidity hidden on {plain_url}"
                )
                assert page_guard.locator("#btn-reset").is_visible(), (
                    "Expected #btn-reset to remain visible on plain production URL"
                )
                if guard_errors:
                    raise AssertionError(f"Plain production URL browser errors: {guard_errors}")
                ctx_guard.close()

            # --- 1. Desktop (1280x800): Build -> Illusion -> Glitch -> BREAK -> Escorted Room 3 -> Room 4 Tribunal -> SOVEREIGN_PACT (1/4) ---
            ctx_desktop = browser.new_context(viewport={"width": 1280, "height": 800})
            page = ctx_desktop.new_page()
            errors_desktop = open_app(page, qa_url)

            assert page.evaluate("() => window.__veil.scene") == "build"
            phase_tag = page.locator("#build-screen .phase-tag").inner_text().strip()
            assert phase_tag == "v0.5 · 8×8", f"Expected 'v0.5 · 8×8', got '{phase_tag}'"

            # Verify Meta-Codex 0/4 & 0/9 initial state without spoiling locked ending names
            codex_title = page.locator("#codex-title").inner_text().strip()
            codex_builds = page.locator("#codex-builds").inner_text().strip()
            codex_text = page.locator("#codex-list").inner_text()
            assert codex_title == "HỒ SƠ KẾT CỤC (0/4)", f"Unexpected codex title: '{codex_title}'"
            assert codex_builds == "Build đã vượt màn: 0/9", f"Unexpected codex builds: '{codex_builds}'"
            assert codex_text.count("??? — Chưa mở khóa") == 4, f"Expected 4 locked chips, got: '{codex_text}'"
            for secret in ("Lưỡi Gươm", "Kẻ Phá Luật", "Người Xé Màn Sương", "Khế Ước Ngang Hàng"):
                assert secret not in codex_text, f"Locked codex spoiled '{secret}': {codex_text}"
            assert page.locator("#build-completed-badge").is_hidden(), "Initial 0/9 build must hide #build-completed-badge"

            page.click('button[data-race-id="dark_elf"]')
            page.click('button[data-class-id="spellblade"]')
            summary = page.locator("#build-summary-stats").inner_text().strip()
            assert summary == "HP 85 · ATK 20", f"Expected 'HP 85 · ATK 20', got '{summary}'"
            assert_no_horizontal_overflow(page, "build-desktop")
            s1 = EVIDENCE_DIR / "01-build-desktop.png"
            page.screenshot(path=str(s1), full_page=True)
            shots.append(s1.name)

            # Switch to default human + brawler and start run
            page.click('button[data-race-id="human"]')
            page.click('button[data-class-id="brawler"]')
            page.click("#btn-build-start")
            page.wait_for_function("() => window.__veil.scene === 'play'")
            assert page.locator("#btn-debug-lucidity").is_visible(), "#btn-debug-lucidity must be visible with ?qa=1"
            assert page.locator("#gameplay-view .phase-tag").inner_text().strip() == "v0.5 · 8×8"

            # Verify >=32px Mute button toggle & StorageService localStorage sync
            audio_btn = page.locator("#btn-toggle-audio")
            audio_box = audio_btn.bounding_box()
            assert audio_box is not None and audio_box["height"] >= 32 and audio_box["width"] >= 32, (
                f"Mute button must be >= 32x32px, got {audio_box}"
            )
            assert audio_btn.inner_text().strip() == "🔊"
            assert audio_btn.get_attribute("aria-label") == "Tắt âm thanh"
            audio_btn.click()
            assert audio_btn.inner_text().strip() == "🔇"
            assert audio_btn.get_attribute("aria-label") == "Bật âm thanh"
            stored_muted = page.evaluate(
                "() => JSON.parse(localStorage.getItem('project_veil_meta_v1') || '{}').muted"
            )
            assert stored_muted is True, f"Expected muted=True in localStorage, got {stored_muted}"
            audio_btn.click()
            assert audio_btn.inner_text().strip() == "🔊"

            assert page.evaluate("() => window.__veil.mode") == "illusion"
            assert page.evaluate("() => window.__veil.state.currentRoomId") == "room_outpost"
            assert page.locator("#inventory-title").inner_text().strip() == "HÀNH TRANG (1/6) · 0 Bạc"
            inv_chip = page.locator("#inventory-list .inventory-chip").first
            assert inv_chip.inner_text().strip() == "Lõi Thánh Vật Ngủ Yên"
            inv_chip.click()
            relic_btn_dormant = page.locator("#btn-use-world_relic")
            assert relic_btn_dormant.is_visible() and relic_btn_dormant.is_disabled(), (
                "Dormant world_relic button must be visible and disabled while UNDECIDED"
            )
            assert relic_btn_dormant.inner_text().strip() == "Chưa thức tỉnh"
            inv_chip.click()

            assert_canvas_rendered(page, "outpost-illusion-desktop")
            assert_no_horizontal_overflow(page, "outpost-illusion-desktop")
            s3 = EVIDENCE_DIR / "03-outpost-illusion-desktop.png"
            page.screenshot(path=str(s3), full_page=True)
            shots.append(s3.name)

            # Raise lucidity to 30 -> Glitch mode
            page.click("#btn-debug-lucidity")
            page.click("#btn-debug-lucidity")
            page.wait_for_function("() => window.__veil.mode === 'glitch'")
            assert page.locator(".game-shell").get_attribute("data-mode") == "glitch"
            s6 = EVIDENCE_DIR / "06-glitch-mode.png"
            page.screenshot(path=str(s6), full_page=True)
            shots.append(s6.name)

            # Raise lucidity to >= 70 -> Filter Choice modal
            for _ in range(3):
                page.click("#btn-debug-lucidity")
            page.wait_for_function("() => window.__veil.scene === 'filter_choice'")
            assert page.locator("#filter-choice-panel").is_visible()
            s7 = EVIDENCE_DIR / "07-filter-choice-modal.png"
            page.screenshot(path=str(s7), full_page=True)
            shots.append(s7.name)

            # Choose BREAK -> Truth mode + verify Lăng Kính Thực Tại (keep intact for SOVEREIGN_PACT) + inspect patrol_01
            page.click("#btn-choose-break")
            page.wait_for_function("() => window.__veil.scene === 'play' && window.__veil.mode === 'truth'")
            assert page.locator(".game-shell").get_attribute("data-mode") == "truth"
            assert page.locator("#veil-status").get_attribute("data-veil") == "break"

            truth_chip = page.locator("#inventory-list .inventory-chip").first
            assert truth_chip.inner_text().strip() == "Lăng Kính Thực Tại"
            truth_chip.click()
            relic_btn_break = page.locator("#btn-use-world_relic")
            assert relic_btn_break.is_enabled(), "Expected #btn-use-world_relic enabled in BREAK mode"
            assert relic_btn_break.inner_text().strip() == "Kích hoạt (+5 ATK, +15 Max HP, hồi 30 HP · 1 lượt)"
            truth_chip.click()

            patrol_pt = page.evaluate(
                """() => {
                    const p = window.__veil.state.entities.find(e => e.id === 'patrol_01');
                    return window.__veil.tileCenter(p.position.x, p.position.y);
                }"""
            )
            assert patrol_pt is not None, "Could not resolve patrol_01 canvas coordinates"
            page.mouse.click(patrol_pt["x"], patrol_pt["y"])
            page.wait_for_function("() => window.__veil.inspectedEntityId === 'patrol_01'")
            inspect_text = page.locator("#inspect-text").inner_text()
            inspect_status = page.locator("#inspect-status").inner_text()
            assert "Tuần Vệ Ngoại Vi" in inspect_text, f"Expected Truth name in inspect: {inspect_text}"
            assert "Hòa bình" in inspect_status, f"Expected peaceful status in BREAK: {inspect_status}"
            s8 = EVIDENCE_DIR / "08-break-truth-mode.png"
            page.screenshot(path=str(s8), full_page=True)
            shots.append(s8.name)

            # Walk Room 1 -> Room 2 -> Room 3 -> captain_01 SURRENDER -> Escorted into Room 4 -> magistrate_01 -> PRESENT_RELIC
            for key in (
                "ArrowUp", "ArrowUp", "ArrowRight", "ArrowRight", "ArrowRight",
                "ArrowRight", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowRight",
                "ArrowUp", "ArrowUp", "ArrowRight", "ArrowRight", "ArrowRight",
                "ArrowRight", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowRight",
                "ArrowDown", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight",
            ):
                page.keyboard.press(key)
            page.wait_for_function("() => window.__veil.scene === 'boss_choice'")
            page.click("#btn-boss-surrender")
            page.wait_for_function(
                "() => window.__veil.scene === 'play' && window.__veil.state.currentRoomId === 'room_inner_court'"
            )
            assert page.locator("#room-name").inner_text().strip() == "Tiền Sảnh Nội Thành"
            assert_canvas_rendered(page, "inner-court-escorted-desktop")
            assert_no_horizontal_overflow(page, "inner-court-escorted-desktop")

            # Verify locked West gate (0,3) while ESCORTED does not consume a turn
            snap_before_gate = zero_turn_snapshot(page)
            page.keyboard.press("ArrowLeft")
            assert zero_turn_snapshot(page) == snap_before_gate
            assert (
                "Cổng sắt phía sau đã đóng chốt trong thời gian mở phiên thẩm vấn Pháp Đình."
                in page.locator("#combat-log").inner_text()
            )

            # Walk East 5 steps along clear y=3 ('D......#') to talk to magistrate_01 at (6,3)
            for _ in range(5):
                page.keyboard.press("ArrowRight")
            page.wait_for_function("() => window.__veil.scene === 'tribunal_choice'")
            assert page.locator("#tribunal-choice-panel").is_visible()
            assert page.locator("#btn-tribunal-accept").is_visible()
            assert page.locator("#btn-tribunal-relic").is_visible()
            assert page.locator("#btn-tribunal-defy").is_visible()
            assert "Trình Lăng Kính Thực Tại" in page.locator("#btn-tribunal-relic").inner_text()
            assert_no_horizontal_overflow(page, "tribunal-choice-desktop")
            s9 = EVIDENCE_DIR / "09-tribunal-choice-desktop.png"
            page.screenshot(path=str(s9), full_page=True)
            shots.append(s9.name)

            # Present Lăng Kính Thực Tại -> transitions seamlessly into room_market_street (ENVOY, +40 Bạc, world_relic intact!)
            page.click("#btn-tribunal-relic")
            page.wait_for_function(
                "() => window.__veil.scene === 'play' && window.__veil.state.currentRoomId === 'room_market_street'"
            )
            assert page.locator("#room-name").inner_text().strip() == "Phố Giao Thương Nội Thành"
            assert page.evaluate("() => window.__veil.state.legalStatus") == "ENVOY"
            assert page.evaluate("() => window.__veil.state.silver") == 40
            assert page.evaluate("() => window.__veil.state.inventory.includes('world_relic')") is True, (
                "ENVOY transition must keep world_relic intact in inventory"
            )
            assert page.locator("#inventory-title").inner_text().strip() == "HÀNH TRANG (1/6) · 40 Bạc"
            assert_canvas_rendered(page, "market-street-hub-desktop")
            assert_no_horizontal_overflow(page, "market-street-hub-desktop")

            # Verify West gate (0,3) TRIBUNAL_CONCLUDED lock does not consume a turn
            snap_before_west_hub = zero_turn_snapshot(page)
            page.keyboard.press("ArrowLeft")
            assert zero_turn_snapshot(page) == snap_before_west_hub
            assert (
                "Cổng Tiền Sảnh Pháp Đình đã đóng chốt sau khi tuyên án — không được tự ý quay lại."
                in page.locator("#combat-log").inner_text()
            )

            # Walk East to (6,3) and bump East expedition gate (7,3) before briefing -> EXPEDITION_UNBRIEFED (no turn lost)
            for _ in range(5):
                page.keyboard.press("ArrowRight")
            snap_before_east_hub = zero_turn_snapshot(page)
            page.keyboard.press("ArrowRight")
            assert zero_turn_snapshot(page) == snap_before_east_hub
            assert page.evaluate("() => window.__veil.state.currentRoomId") == "room_market_street"
            assert (
                "Chưa nhận ủy thác hay lệnh di chuyển ngoài thành"
                in page.locator("#combat-log").inner_text()
            )

            # Walk from (6,3) -> (4,4) -> bump dwarf_smith_01 at (4,5) to open #hub-service-panel
            for key in ("ArrowLeft", "ArrowLeft", "ArrowDown", "ArrowDown"):
                page.keyboard.press(key)
            page.wait_for_function("() => window.__veil.scene === 'hub_service'")
            assert page.locator("#hub-service-panel").is_visible()
            assert page.locator("#dpad-panel").is_hidden()
            assert page.evaluate("() => window.__veil.state.hasAcceptedExpedition") is True
            assert "Thợ Rèn Trưởng Người Lùn · 40 Bạc" in page.locator("#hub-service-title").inner_text()
            assert page.locator("#btn-hub-buy").is_enabled()
            assert "Mua tiếp tế — 15 Bạc · +35 HP" in page.locator("#btn-hub-buy").inner_text()
            assert page.locator("#btn-hub-rest").is_disabled()
            assert "HP đã đầy" in page.locator("#btn-hub-rest").inner_text()
            assert page.locator("#btn-hub-close").is_enabled()
            assert_no_horizontal_overflow(page, "hub-service-market-desktop")
            s10 = EVIDENCE_DIR / "10-hub-service-market.png"
            page.screenshot(path=str(s10), full_page=True)
            shots.append(s10.name)

            # Buy border_ration_pack (-15 Bạc -> 25 Bạc, 2/6 inventory), then close Hub menu
            page.click("#btn-hub-buy")
            page.wait_for_function("() => window.__veil.state.silver === 25")
            assert page.locator("#inventory-title").inner_text().strip() == "HÀNH TRANG (2/6) · 25 Bạc"
            assert page.evaluate("() => window.__veil.state.inventory.includes('border_ration_pack')") is True
            assert "Thợ Rèn Trưởng Người Lùn · 25 Bạc" in page.locator("#hub-service-title").inner_text()

            page.click("#btn-hub-close")
            page.wait_for_function("() => window.__veil.scene === 'play'")
            page.wait_for_function("() => window.scrollY <= 1", timeout=5000)
            assert page.locator("#hub-service-panel").is_hidden()
            assert page.locator("#dpad-panel").is_visible()

            # Walk from (4,4) -> (4,3) -> East gate (7,3) -> enter room_abandoned_border (10x10)!
            for key in ("ArrowUp", "ArrowRight", "ArrowRight", "ArrowRight"):
                page.keyboard.press(key)
            page.wait_for_function(
                "() => window.__veil.scene === 'play' && window.__veil.state.currentRoomId === 'room_abandoned_border'"
            )
            page.wait_for_function("() => window.scrollY <= 1", timeout=5000)
            assert page.locator("#room-name").inner_text().strip() == "Biên Trấn Bỏ Hoang"
            assert page.locator("#gameplay-view .phase-tag").inner_text().strip() == "v0.5 · 10×10", (
                f"Expected 'v0.5 · 10×10', got '{page.locator('#gameplay-view .phase-tag').inner_text().strip()}'"
            )
            assert page.locator("#legend-object").is_visible(), "Expected #legend-object visible in room_abandoned_border"
            assert_canvas_rendered(page, "abandoned-border-10x10-desktop")
            assert_no_horizontal_overflow(page, "abandoned-border-10x10-desktop")

            # 1-tap inspect border_stele_200 at (3,4) from spawn (1,4) -> hides HP/ATK and shows stele status
            stele_pt = page.evaluate(
                """() => {
                    const s = window.__veil.state.entities.find(e => e.id === 'border_stele_200');
                    return window.__veil.tileCenter(s.position.x, s.position.y);
                }"""
            )
            assert stele_pt is not None, "Could not resolve border_stele_200 10x10 tileCenter"
            page.mouse.click(stele_pt["x"], stele_pt["y"])
            page.wait_for_function("() => window.__veil.inspectedEntityId === 'border_stele_200'")
            stele_inspect_text = page.locator("#inspect-text").inner_text().strip()
            stele_inspect_status = page.locator("#inspect-status").inner_text().strip()
            assert stele_inspect_text == "Bia Ghi Án Biên Trấn Cũ", (
                f"Stele inspect must hide HP/ATK and show exact name, got '{stele_inspect_text}'"
            )
            assert stele_inspect_status == "Vật thể khảo cổ — Bước chạm để đọc", (
                f"Unexpected stele inspect status: '{stele_inspect_status}'"
            )
            page.click("#btn-inspect-close")

            # Step to (2,4) and bump border_stele_200 at (3,4) -> 0 turns lost & OBJECT_INSPECTED verbatim in log
            page.keyboard.press("ArrowRight")
            page.wait_for_function("() => window.__veil.state.player.position.x === 2")
            snap_before_stele = zero_turn_snapshot(page)
            page.keyboard.press("ArrowRight")
            assert zero_turn_snapshot(page) == snap_before_stele, (
                "Touching border_stele_200 must consume 0 turns (no entity movement/HP or guard state change)"
            )
            assert "Bia Ghi Án Biên Trấn Cũ:" in page.locator("#combat-log").inner_text(), (
                "Expected Bia Ghi Án Biên Trấn Cũ inscription in #combat-log"
            )
            s11 = EVIDENCE_DIR / "11-abandoned-border-10x10-desktop.png"
            page.screenshot(path=str(s11), full_page=True)
            shots.append(s11.name)

            # Traverse 10x10 border to pick up shattered_relic_shard at (8,8), then return via West Gate (0,4)
            for _ in range(60):
                if page.evaluate("() => window.__veil.state.inventory.includes('shattered_relic_shard')"):
                    break
                step_in_abandoned_border_toward(page, 8, 8)
            assert page.evaluate("() => window.__veil.state.inventory.includes('shattered_relic_shard')") is True, (
                "Failed to pick up shattered_relic_shard at (8,8) in room_abandoned_border"
            )

            for _ in range(60):
                if page.evaluate("() => window.__veil.state.currentRoomId === 'room_market_street'"):
                    break
                step_in_abandoned_border_toward(page, 0, 4)
            assert page.evaluate("() => window.__veil.state.currentRoomId") == "room_market_street", (
                "West Gate (0,4) must return player to room_market_street"
            )
            assert page.locator("#gameplay-view .phase-tag").inner_text().strip() == "v0.5 · 8×8", (
                "Returning to 8x8 Hub must restore phase-tag to 'v0.5 · 8×8'"
            )

            # Walk from (6,3) -> (4,4) -> bump dwarf_smith_01 at (4,5) -> click #btn-hub-submit (+70 Bạc -> 95) -> SOVEREIGN_PACT 7B ending!
            for key in ("ArrowLeft", "ArrowLeft", "ArrowDown", "ArrowDown"):
                page.keyboard.press(key)
            page.wait_for_function("() => window.__veil.scene === 'hub_service'")
            submit_btn = page.locator("#btn-hub-submit")
            assert submit_btn.is_visible() and submit_btn.is_enabled(), (
                "Expected #btn-hub-submit visible and enabled when holding shattered_relic_shard"
            )
            assert "Nộp vật chứng Mảnh Báu Vật — +70 Bạc" in submit_btn.inner_text(), (
                f"Unexpected #btn-hub-submit label: '{submit_btn.inner_text()}'"
            )
            submit_btn.click()

            page.wait_for_function("() => window.__veil.scene === 'ending'")
            assert page.evaluate("() => window.__veil.state.silver") == 95, (
                f"Expected silver 95 (40 - 15 + 70), got {page.evaluate('() => window.__veil.state.silver')}"
            )
            ending_panel_text = page.locator("#ending-panel").inner_text()
            assert "Kết cục 4: Khế Ước Ngang Hàng" in ending_panel_text, (
                f"Expected 'Kết cục 4: Khế Ước Ngang Hàng' in #ending-panel, got: {ending_panel_text}"
            )
            assert (
                "Mảnh Báu Vật Rạn Vỡ từ chu kỳ hai trăm năm trước được niêm phong làm vật chứng gửi thẳng tới Công Đường Pháp Chế."
                in ending_panel_text
            ), f"Expected v0.5.1 7B SOVEREIGN_PACT body in #ending-panel, got: {ending_panel_text}"
            assert "HỒ SƠ KẾT CỤC (1/4)" in ending_panel_text, (
                f"Expected 'HỒ SƠ KẾT CỤC (1/4)' in #ending-panel, got: {ending_panel_text}"
            )
            assert "Build đã vượt màn: 1/9" in ending_panel_text, (
                f"Expected 'Build đã vượt màn: 1/9' in #ending-panel, got: {ending_panel_text}"
            )
            ending_build_cls = page.locator("#btn-ending-build").get_attribute("class") or ""
            ending_reset_cls = page.locator("#btn-ending-reset").get_attribute("class") or ""
            assert "action-accent" in ending_build_cls and "action-accent" not in ending_reset_cls, (
                f"Expected #btn-ending-build to be primary action-accent CTA, got build='{ending_build_cls}', reset='{ending_reset_cls}'"
            )
            assert_no_horizontal_overflow(page, "sovereign-pact-7b-ending-desktop")
            s12 = EVIDENCE_DIR / "12-sovereign-pact-7b-ending.png"
            page.screenshot(path=str(s12), full_page=True)
            shots.append(s12.name)

            page.click("#btn-ending-build")
            page.wait_for_function("() => window.__veil.scene === 'build'")
            assert page.locator("#codex-title").inner_text().strip() == "HỒ SƠ KẾT CỤC (1/4)"
            assert page.locator("#codex-builds").inner_text().strip() == "Build đã vượt màn: 1/9"
            unlocked_codex = page.locator("#codex-list").inner_text()
            assert "✓ Khế Ước Ngang Hàng" in unlocked_codex, (
                f"Expected unlocked SOVEREIGN_PACT in codex: {unlocked_codex}"
            )
            assert unlocked_codex.count("??? — Chưa mở khóa") == 3
            assert page.locator("#build-completed-badge").is_visible(), (
                "Completed human:brawler build must show #build-completed-badge on #build-screen"
            )
            assert page.locator("#build-completed-badge").inner_text().strip() == "✓ Đã vượt màn"
            page.click('button[data-race-id="dark_elf"]')
            assert page.locator("#build-completed-badge").is_hidden(), (
                "Uncompleted dark_elf:brawler build must hide #build-completed-badge"
            )

            if errors_desktop:
                raise AssertionError(f"Desktop browser errors: {errors_desktop}")
            ctx_desktop.close()

            # --- 2. Mobile SE (375x667): Build Screen + Sticky Footer + 0px-Shift 1-Tap Inspect ---
            ctx_se = browser.new_context(viewport={"width": 375, "height": 667})
            page_se = ctx_se.new_page()
            errors_se = open_app(page_se, qa_url)

            assert_no_horizontal_overflow(page_se, "build-mobile-375")
            assert page_se.locator("#codex-panel").is_visible(), "#codex-panel must be visible on 375x667"
            start_bottom_se = page_se.evaluate(
                "() => document.querySelector('#btn-build-start').getBoundingClientRect().bottom"
            )
            assert start_bottom_se <= 667.5, (
                f"Sticky #btn-build-start pushed out of 375x667 viewport: bottom={start_bottom_se}"
            )
            s2 = EVIDENCE_DIR / "02-build-mobile-375.png"
            page_se.screenshot(path=str(s2), full_page=False)
            shots.append(s2.name)

            # Verify scrolling to bottom of Build Screen never hides 3rd class card under sticky footer
            page_se.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
            overlap_ok = page_se.evaluate(
                """() => {
                    const card = document.querySelector('button[data-class-id="spellblade"]');
                    const footer = document.querySelector('.build-footer');
                    if (!card || !footer) return false;
                    return card.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top + 2;
                }"""
            )
            assert overlap_ok, "Last class card (spellblade) overlapped sticky .build-footer on 375x667"

            page_se.click("#btn-build-start")
            page_se.wait_for_function("() => window.__veil.scene === 'play'")
            assert_canvas_rendered(page_se, "play-mobile-375")
            assert_no_horizontal_overflow(page_se, "play-mobile-375")
            canvas_w_se = page_se.evaluate("() => document.querySelector('#game-canvas').getBoundingClientRect().width")
            assert abs(canvas_w_se - 224) <= 1.0, f"Expected 224px canvas on 375x667, got {canvas_w_se}"
            legend_text_se = page_se.locator("#legend-row").inner_text()
            assert "Chạm thực thể ở xa để xem HP/ATK (không tốn lượt)" in legend_text_se, (
                f"Missing 0px-height remote inspect hint in #legend-row: {legend_text_se}"
            )

            # Verify 0px layout shift on #log-section when toggling 1-tap inspect
            before_y = page_se.evaluate(
                "() => document.querySelector('#log-section').getBoundingClientRect().top"
            )
            patrol_pt_se = page_se.evaluate(
                """() => {
                    const p = window.__veil.state.entities.find(e => e.id === 'patrol_01');
                    return window.__veil.tileCenter(p.position.x, p.position.y);
                }"""
            )
            page_se.mouse.click(patrol_pt_se["x"], patrol_pt_se["y"])
            page_se.wait_for_function("() => window.__veil.inspectedEntityId === 'patrol_01'")
            after_y = page_se.evaluate(
                "() => document.querySelector('#log-section').getBoundingClientRect().top"
            )
            shift = abs(after_y - before_y)
            assert shift <= 1.0, f"Inspect caused layout shift on 375x667: {shift:.2f}px (before={before_y}, after={after_y})"

            inspect_illusion = page_se.locator("#inspect-text").inner_text()
            assert "Chiến Binh Vong Cốt" in inspect_illusion, f"Expected Illusion name, got: {inspect_illusion}"
            assert "Tuần Vệ" not in inspect_illusion, f"Truth leaked in Illusion mode: {inspect_illusion}"

            s5 = EVIDENCE_DIR / "05-inspect-mobile-375.png"
            page_se.screenshot(path=str(s5), full_page=False)
            shots.append(s5.name)

            # Verify Khung Thể Dị Hình · Thiết Vệ + Phản Công +10 keeps full untruncated #build-hud & 1-line secondary HUD on 375x667
            page_se.click("#btn-header-build")
            page_se.wait_for_function("() => window.__veil.scene === 'build'")
            page_se.click('button[data-race-id="undead_outsider"]')
            page_se.click('button[data-class-id="iron_vanguard"]')
            page_se.click("#btn-build-start")
            page_se.wait_for_function("() => window.__veil.scene === 'play'")
            hud_h_before = page_se.evaluate(
                "() => document.querySelector('#hud-row-secondary').getBoundingClientRect().height"
            )
            # Walk toward patrol_01 (1,3 -> 2,3 -> 3,3 -> 4,4) then WAIT to arm Phản Công +10
            for key in ("ArrowRight", "ArrowRight", "ArrowDown", "ArrowRight"):
                page_se.keyboard.press(key)
            for _ in range(4):
                if page_se.evaluate("() => window.__veil.state.isRiposteReady"):
                    break
                page_se.click("#btn-wait")
            assert page_se.evaluate("() => window.__veil.state.isRiposteReady") is True, (
                "Expected isRiposteReady === True after guarding against patrol_01"
            )
            assert page_se.locator("#riposte-badge").inner_text().strip() == "Phản Công +10"

            build_hud_metrics = page_se.evaluate(
                """() => {
                    const el = document.querySelector('#build-hud');
                    if (!el) return null;
                    return {
                        text: (el.textContent || '').trim(),
                        scrollWidth: el.scrollWidth,
                        clientWidth: el.clientWidth,
                    };
                }"""
            )
            assert build_hud_metrics is not None
            assert build_hud_metrics["text"] == "Khung Thể Dị Hình · Thiết Vệ", (
                f"Expected full build label on 375x667, got '{build_hud_metrics['text']}'"
            )
            assert "..." not in build_hud_metrics["text"] and "…" not in build_hud_metrics["text"]
            assert build_hud_metrics["scrollWidth"] <= build_hud_metrics["clientWidth"] + 1, (
                f"#build-hud visually truncated via CSS ellipsis on 375x667: {build_hud_metrics}"
            )

            hud_h_after = page_se.evaluate(
                "() => document.querySelector('#hud-row-secondary').getBoundingClientRect().height"
            )
            assert abs(hud_h_after - hud_h_before) <= 2.0, (
                f"#riposte-badge broke 1-line secondary HUD on 375x667 (before={hud_h_before}, after={hud_h_after})"
            )
            sec_hud_fits = page_se.evaluate(
                """() => {
                    const el = document.querySelector('#hud-row-secondary');
                    return Boolean(el && el.scrollWidth <= el.clientWidth + 1);
                }"""
            )
            assert sec_hud_fits, "#hud-row-secondary clipped pills horizontally on 375x667 with Phản Công +10"
            assert_no_horizontal_overflow(page_se, "riposte-hud-mobile-375")

            # BUG-02 regression: trigger lucidity pulse (+15) -> 30/100 (+15) + Màn Che: Nhiễu while Phản Công +10 is active on 375x667
            page_se.click("#btn-debug-lucidity")
            page_se.click("#btn-debug-lucidity")
            page_se.wait_for_function("() => window.__veil.mode === 'glitch'")
            worst_case_hud = page_se.evaluate(
                """() => {
                    const row = document.querySelector('#hud-row-secondary');
                    const luc = document.querySelector('#lucidity-hud');
                    const veil = document.querySelector('#veil-status');
                    const rip = document.querySelector('#riposte-badge');
                    return {
                        rowHeight: row ? row.getBoundingClientRect().height : 0,
                        rowScrollWidth: row ? row.scrollWidth : 0,
                        rowClientWidth: row ? row.clientWidth : 0,
                        riposteText: rip ? (rip.textContent || '').trim() : '',
                        lucidityText: luc ? (luc.textContent || '').trim() : '',
                        veilText: veil ? (veil.textContent || '').trim() : '',
                        veilScrollWidth: veil ? veil.scrollWidth : 0,
                        veilClientWidth: veil ? veil.clientWidth : 0,
                    };
                }"""
            )
            assert worst_case_hud["riposteText"] == "Phản Công +10", (
                f"BUG-02 setup: expected Phản Công +10, got {worst_case_hud}"
            )
            assert "(+15)" in worst_case_hud["lucidityText"], (
                f"BUG-02 setup: expected (+15) pulse in #lucidity-hud, got {worst_case_hud}"
            )
            assert worst_case_hud["veilText"] == "Màn Che: Nhiễu", (
                f"BUG-02 setup: expected 'Màn Che: Nhiễu', got {worst_case_hud}"
            )
            assert abs(worst_case_hud["rowHeight"] - hud_h_before) <= 2.0, (
                f"BUG-02 regression: secondary HUD broke 1-line height on 375x667: {worst_case_hud}"
            )
            assert worst_case_hud["rowScrollWidth"] <= worst_case_hud["rowClientWidth"] + 1, (
                f"BUG-02 regression: #hud-row-secondary overflowed on 375x667: {worst_case_hud}"
            )
            assert worst_case_hud["veilScrollWidth"] <= worst_case_hud["veilClientWidth"] + 1, (
                f"BUG-02 regression: #veil-status text clipped on 375x667: {worst_case_hud}"
            )
            assert_no_horizontal_overflow(page_se, "riposte-pulse-glitch-mobile-375")

            # Also verify Mobile SE (375x667) #hub-service-panel AND room_abandoned_border (10x10) with 0px overflow & <=1px stele inspect shift
            page_se.click("#btn-header-build")
            page_se.wait_for_function("() => window.__veil.scene === 'build'")
            page_se.click('button[data-race-id="human"]')
            page_se.click('button[data-class-id="brawler"]')
            page_se.click("#btn-build-start")
            page_se.wait_for_function("() => window.__veil.scene === 'play'")
            for _ in range(5):
                page_se.click("#btn-debug-lucidity")
            page_se.wait_for_function("() => window.__veil.scene === 'filter_choice'")
            page_se.click("#btn-choose-break")
            page_se.wait_for_function("() => window.__veil.scene === 'play'")
            for key in (
                "ArrowUp", "ArrowUp", "ArrowRight", "ArrowRight", "ArrowRight",
                "ArrowRight", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowRight",
                "ArrowUp", "ArrowUp", "ArrowRight", "ArrowRight", "ArrowRight",
                "ArrowRight", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowRight",
                "ArrowDown", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowRight",
            ):
                page_se.keyboard.press(key)
            page_se.wait_for_function("() => window.__veil.scene === 'boss_choice'")
            page_se.click("#btn-boss-surrender")
            page_se.wait_for_function(
                "() => window.__veil.scene === 'play' && window.__veil.state.currentRoomId === 'room_inner_court'"
            )
            for _ in range(5):
                page_se.keyboard.press("ArrowRight")
            page_se.wait_for_function("() => window.__veil.scene === 'tribunal_choice'")
            page_se.click("#btn-tribunal-relic")
            page_se.wait_for_function(
                "() => window.__veil.scene === 'play' && window.__veil.state.currentRoomId === 'room_market_street'"
            )
            # Walk from (1,3) -> (1,4) -> (4,4) -> bump dwarf_smith_01 at (4,5)
            for key in ("ArrowDown", "ArrowRight", "ArrowRight", "ArrowRight", "ArrowDown"):
                page_se.keyboard.press(key)
            page_se.wait_for_function("() => window.__veil.scene === 'hub_service'")
            assert page_se.locator("#hub-service-panel").is_visible()
            assert_no_horizontal_overflow(page_se, "hub-service-mobile-375")
            s13 = EVIDENCE_DIR / "13-hub-service-mobile-375.png"
            page_se.screenshot(path=str(s13), full_page=False)
            shots.append(s13.name)

            # Close Hub menu -> BUG-05 smooth scroll back to top -> walk East gate (7,3) -> room_abandoned_border (v0.5 · 10×10)
            page_se.click("#btn-hub-close")
            page_se.wait_for_function("() => window.__veil.scene === 'play'")
            page_se.wait_for_function("() => window.scrollY <= 1", timeout=5000)
            for key in ("ArrowUp", "ArrowRight", "ArrowRight", "ArrowRight"):
                page_se.keyboard.press(key)
            page_se.wait_for_function(
                "() => window.__veil.scene === 'play' && window.__veil.state.currentRoomId === 'room_abandoned_border'"
            )
            page_se.wait_for_function("() => window.scrollY <= 1", timeout=5000)
            assert page_se.locator("#gameplay-view .phase-tag").inner_text().strip() == "v0.5 · 10×10"
            canvas_w_border_se = page_se.evaluate(
                "() => document.querySelector('#game-canvas').getBoundingClientRect().width"
            )
            assert abs(canvas_w_border_se - 220) <= 1.0, (
                f"Expected 220px (10x22px) canvas on 375x667 in 10x10 border, got {canvas_w_border_se}"
            )
            assert_canvas_rendered(page_se, "abandoned-border-10x10-mobile-375")
            assert_no_horizontal_overflow(page_se, "abandoned-border-10x10-mobile-375")

            # Verify 0px layout shift on #log-section when tapping border_stele_200 on 375x667
            border_before_y = page_se.evaluate(
                "() => document.querySelector('#log-section').getBoundingClientRect().top"
            )
            stele_pt_se = page_se.evaluate(
                """() => {
                    const s = window.__veil.state.entities.find(e => e.id === 'border_stele_200');
                    return window.__veil.tileCenter(s.position.x, s.position.y);
                }"""
            )
            assert stele_pt_se is not None
            page_se.mouse.click(stele_pt_se["x"], stele_pt_se["y"])
            page_se.wait_for_function("() => window.__veil.inspectedEntityId === 'border_stele_200'")
            border_after_y = page_se.evaluate(
                "() => document.querySelector('#log-section').getBoundingClientRect().top"
            )
            border_shift = abs(border_after_y - border_before_y)
            assert border_shift <= 1.0, (
                f"Stele inspect caused layout shift on 375x667: {border_shift:.2f}px"
            )
            assert page_se.locator("#inspect-text").inner_text().strip() == "Bia Ghi Án Biên Trấn Cũ"
            page_se.click("#btn-inspect-close")
            s14 = EVIDENCE_DIR / "14-abandoned-border-10x10-mobile-375.png"
            page_se.screenshot(path=str(s14), full_page=False)
            shots.append(s14.name)

            if errors_se:
                raise AssertionError(f"Mobile 375x667 browser errors: {errors_se}")
            ctx_se.close()

            # --- 3. Mobile 14 (390x844): Outpost Illusion Gameplay View (320x320 Canvas) + KEEP Relic (-35!) ---
            ctx_m14 = browser.new_context(viewport={"width": 390, "height": 844})
            page_m14 = ctx_m14.new_page()
            errors_m14 = open_app(page_m14, qa_url)

            page_m14.click("#btn-build-start")
            page_m14.wait_for_function("() => window.__veil.scene === 'play'")
            assert_canvas_rendered(page_m14, "outpost-mobile-390")
            assert_no_horizontal_overflow(page_m14, "outpost-mobile-390")
            canvas_w_m14 = page_m14.evaluate(
                "() => document.querySelector('#game-canvas').getBoundingClientRect().width"
            )
            assert abs(canvas_w_m14 - 320) <= 1.0, f"Expected 320px canvas on 390x844, got {canvas_w_m14}"

            # Exercise keyboard movement (ArrowRight) + logged WAIT turn and verify turn-start log divider
            page_m14.keyboard.press("ArrowRight")
            page_m14.wait_for_function("() => window.__veil.state.player.position.x === 2")
            page_m14.click("#btn-wait")
            turn_starts = page_m14.locator("#combat-log li.log-turn-start").count()
            assert turn_starts >= 2, f"Expected >= 2 .log-turn-start entries after logged turn, got {turn_starts}"

            s4 = EVIDENCE_DIR / "04-outpost-illusion-mobile-390.png"
            page_m14.screenshot(path=str(s4), full_page=False)
            shots.append(s4.name)

            # Verify KEEP branch world_relic (Trái Tim Chinh Phạt) deals 35 damage & pins surviving target cleanly
            for _ in range(5):
                page_m14.click("#btn-debug-lucidity")
            page_m14.wait_for_function("() => window.__veil.scene === 'filter_choice'")
            page_m14.click("#btn-choose-keep")
            page_m14.wait_for_function("() => window.__veil.scene === 'play'")
            keep_chip = page_m14.locator("#inventory-list .inventory-chip").first
            assert keep_chip.inner_text().strip() == "Trái Tim Chinh Phạt"
            keep_chip.click()
            page_m14.click("#btn-use-world_relic")
            patrol_hp_after = page_m14.evaluate(
                "() => window.__veil.state.entities.find(e => e.id === 'patrol_01')?.hp"
            )
            assert patrol_hp_after == 15, f"Expected patrol_01 HP 15 after 35 relic damage, got {patrol_hp_after}"
            assert page_m14.evaluate("() => window.__veil.inspectedEntityId") == "patrol_01"
            assert_no_horizontal_overflow(page_m14, "relic-keep-mobile-390")

            # BUG-01 browser regression: carry healing_tonic into Room 2, cross lucidity >= 70 (UNDECIDED),
            # assert 0 .log-truth & 0 .chip-truth, then choose KEEP and assert 0 '[SỰ THẬT]' in #combat-log
            page_m14.click("#btn-reset")
            page_m14.wait_for_function(
                "() => window.__veil.scene === 'play' && window.__veil.state.currentRoomId === 'room_outpost' && window.__veil.state.lucidity === 0"
            )
            # Walk up to patrol_01, defeat it, and pick up healing_tonic
            for key in ("ArrowRight", "ArrowRight", "ArrowDown", "ArrowRight"):
                page_m14.keyboard.press(key)
            for _ in range(12):
                patrol_alive = page_m14.evaluate(
                    "() => (window.__veil.state.entities.find(e => e.id === 'patrol_01')?.hp ?? 0) > 0"
                )
                if not patrol_alive:
                    break
                # Step toward patrol_01 to strike it
                move_key = page_m14.evaluate(
                    """() => {
                        const st = window.__veil.state;
                        const p = st.player.position;
                        const t = st.entities.find(e => e.id === 'patrol_01');
                        if (!t) return null;
                        if (t.position.x > p.x) return 'ArrowRight';
                        if (t.position.x < p.x) return 'ArrowLeft';
                        if (t.position.y > p.y) return 'ArrowDown';
                        return 'ArrowUp';
                    }"""
                )
                if move_key:
                    page_m14.keyboard.press(move_key)
            # Step onto dropped healing_tonic
            for _ in range(10):
                if page_m14.evaluate("() => window.__veil.state.inventory.includes('healing_tonic')"):
                    break
                move_key = page_m14.evaluate(
                    """() => {
                        const st = window.__veil.state;
                        const p = st.player.position;
                        const g = st.groundItems.find(i => i.roomId === 'room_outpost' && i.itemId === 'healing_tonic');
                        if (!g) return null;
                        if (g.position.x > p.x) return 'ArrowRight';
                        if (g.position.x < p.x) return 'ArrowLeft';
                        if (g.position.y > p.y) return 'ArrowDown';
                        return 'ArrowUp';
                    }"""
                )
                if not move_key:
                    break
                page_m14.keyboard.press(move_key)
            assert page_m14.evaluate("() => window.__veil.state.inventory.includes('healing_tonic')") is True, (
                "BUG-01 setup: expected healing_tonic in inventory before entering Room 2"
            )
            # Raise lucidity to 55..69 (still UNDECIDED) so entering Room 2 ambient pushes >= 70 immediately
            while page_m14.evaluate("() => window.__veil.state.lucidity < 60"):
                page_m14.click("#btn-debug-lucidity")
            # Walk around (5,3) pillar via clear y=4 lane -> (6,4) -> (6,3) -> East door (7,3) -> enter room_depot
            for _ in range(20):
                if page_m14.evaluate("() => window.__veil.state.currentRoomId === 'room_depot'"):
                    break
                move_key = page_m14.evaluate(
                    """() => {
                        const p = window.__veil.state.player.position;
                        if (p.x < 6) {
                            if (p.y < 4) return 'ArrowDown';
                            if (p.y > 4) return 'ArrowUp';
                            return 'ArrowRight';
                        }
                        if (p.y > 3) return 'ArrowUp';
                        if (p.y < 3) return 'ArrowDown';
                        return 'ArrowRight';
                    }"""
                )
                page_m14.keyboard.press(move_key)
            # Ensure filter_choice modal is open at >= 70 UNDECIDED
            while page_m14.evaluate("() => window.__veil.scene !== 'filter_choice'"):
                page_m14.click("#btn-debug-lucidity")
            assert page_m14.locator("#filter-choice-panel").is_visible(), (
                "BUG-01 check: expected #filter-choice-panel visible in Room 2 at 70-UNDECIDED"
            )
            assert page_m14.locator("#combat-log .log-truth").count() == 0, (
                f"BUG-01 regression: found .log-truth at 70-UNDECIDED: {page_m14.locator('#combat-log').inner_text()}"
            )
            assert page_m14.locator("#inventory-list .chip-truth").count() == 0, (
                "BUG-01 regression: found .chip-truth on inventory items at 70-UNDECIDED"
            )
            assert "[SỰ THẬT]" not in page_m14.locator("#combat-log").inner_text(), (
                f"BUG-01 regression: '[SỰ THẬT]' leaked at 70-UNDECIDED: {page_m14.locator('#combat-log').inner_text()}"
            )

            # Choose KEEP -> verify zero residual [SỰ THẬT] or .log-truth in #combat-log
            page_m14.click("#btn-choose-keep")
            page_m14.wait_for_function("() => window.__veil.scene === 'play'")
            assert page_m14.locator("#combat-log .log-truth").count() == 0, (
                "BUG-01 regression: found residual .log-truth in #combat-log after KEEP"
            )
            assert "[SỰ THẬT]" not in page_m14.locator("#combat-log").inner_text(), (
                f"BUG-01 regression: residual '[SỰ THẬT]' stuck in #combat-log after KEEP: {page_m14.locator('#combat-log').inner_text()}"
            )
            assert page_m14.locator("#inventory-list .chip-truth").count() == 0, (
                "BUG-01 regression: found .chip-truth in inventory after KEEP"
            )

            if errors_m14:
                raise AssertionError(f"Mobile 390x844 browser errors: {errors_m14}")
            ctx_m14.close()

        finally:
            browser.close()

    return sorted(shots)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run & Observe Playwright Visual QA for Project VEIL.")
    parser.add_argument("--url", help="Use an already running URL instead of starting vite preview.")
    parser.add_argument("--skip-build", action="store_true", help="Skip `npm run build` before vite preview.")
    parser.add_argument(
        "--skip-prod-guard",
        action="store_true",
        help="Skip checking that window.__veil is undefined without ?qa=1 (useful when --url points to vite dev).",
    )
    args = parser.parse_args()

    server_proc: subprocess.Popen[str] | None = None
    try:
        if args.url:
            target_url = with_qa_query(args.url)
        else:
            if not args.skip_build:
                subprocess.run(["npm", "run", "build"], cwd=ROOT, check=True)
            port = find_free_port()
            plain_preview_url = f"http://127.0.0.1:{port}/project-veil/"
            target_url = with_qa_query(plain_preview_url)
            server_proc = subprocess.Popen(
                ["npx", "vite", "preview", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
                cwd=ROOT,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
            wait_for_server(plain_preview_url)

        shots = run_qa(target_url, check_prod_guard=not args.skip_prod_guard)
        print(
            f"Run result: PASS | url=?qa=1 | prod_guard=window.__veil===undefined | "
            f"viewports=1280x800,375x667,390x844 | errors=0 | inspect_shift<=1px | "
            f"evidence={len(shots)} shots in production/qa/evidence/"
        )
        for name in shots:
            print(f"  - production/qa/evidence/{name}")
        return 0
    finally:
        if server_proc is not None:
            server_proc.terminate()
            try:
                server_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server_proc.kill()


if __name__ == "__main__":
    sys.exit(main())
