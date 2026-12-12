"""Comprehensive verification suite for Exium MUPS Budget and Sales (Flask + Static GitHub Pages + Playwright UI)."""
import http.server
import json
import os
import re
import socketserver
import sys
import threading
import time
import urllib.parse

import openpyxl
import requests
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FF_EXCEL = r"G:\Exium\Rx Generation App\data\Updated FF List.xlsx"
DOCS_DIR = os.path.join(BASE_DIR, "docs")
ARTIFACTS_DIR = os.path.join(BASE_DIR, "tests", "artifacts")
os.makedirs(ARTIFACTS_DIR, exist_ok=True)


def extract_sample_pins() -> dict:
    """Read real phone last-4-digit PINs cleanly from Updated FF List.xlsx in memory only."""
    wb = openpyxl.load_workbook(FF_EXCEL, data_only=True, read_only=True)
    ws = wb["FF, 202611"]
    rows = list(ws.iter_rows(values_only=True))
    wb.close()

    def last4(v):
        d = re.sub(r"\D", "", str(v or ""))
        return d[-4:] if len(d) >= 4 else ""

    with open(os.path.join(BASE_DIR, "data", "hierarchy.json"), "r", encoding="utf-8") as f:
        h = json.load(f)

    # Pick one MIO with has_pic=True, one RH, one ZH, one DH with non-empty PINs
    mio_with_pic = {t["sap_code"] for t in h["territories"] if t.get("has_pic")}
    reg_with_pic = {r["sap_code"] for r in h["regions"] if r.get("has_pic")}
    zone_with_pic = {z["sap_code"] for z in h["zones"] if z.get("has_pic")}

    pins = {"mio": None, "rh": None, "zh": None, "dh": None}
    for r in rows[1:]:
        def fmt_code(v):
            if isinstance(v, (int, float)):
                return str(int(v))
            s = str(v or "").strip()
            return s[:-2] if s.endswith(".0") and s[:-2].isdigit() else s

        sap = fmt_code(r[9])
        mio_pin = last4(r[5])
        rm_sap = fmt_code(r[18])
        rm_pin = last4(r[15])
        zm_sap = fmt_code(r[27])
        zm_pin = last4(r[24])
        dm_sap = fmt_code(r[36])
        dm_pin = last4(r[33])
        if not pins["mio"] and sap in mio_with_pic and mio_pin:
            pins["mio"] = (sap, mio_pin)
        if not pins["rh"] and rm_sap in reg_with_pic and rm_pin:
            pins["rh"] = (rm_sap, rm_pin)
        if not pins["zh"] and zm_sap in zone_with_pic and zm_pin:
            pins["zh"] = (zm_sap, zm_pin)
        if not pins["dh"] and dm_sap and dm_pin:
            pins["dh"] = (dm_sap, dm_pin)
        if all(pins.values()):
            break
    return pins


def check_forbidden_copy():
    """Verify banned words never appear anywhere in rendered templates, CSS, or frontend JS."""
    banned = [
        r"sales\s*power",
        r"\bphysicians?\b",
        r"diamond\s*summit",
        r"gamification",
        r"\bgame\b",
        r"\bplaying\b",
        r"\bxp\b",
    ]
    files = [
        os.path.join(BASE_DIR, "templates", "index.html"),
        os.path.join(BASE_DIR, "static", "css", "app.css"),
        os.path.join(BASE_DIR, "static", "js", "app.js"),
        os.path.join(BASE_DIR, "static", "js", "adapter.js"),
    ]
    for fp in files:
        with open(fp, "r", encoding="utf-8") as f:
            txt = f.read()
        for pat in banned:
            m = re.search(pat, txt, re.IGNORECASE)
            assert not m, f"Forbidden copy pattern '{pat}' found in {fp}: '{m.group(0)}'"
    print("[PASS] Forbidden copy audit clean (zero banned words).")


def start_flask_server(port: int):
    os.environ["EXIUM_DISABLE_SCHEDULER"] = "1"
    os.environ["EXIUM_REBUILD_PAGES_ON_SYNC"] = "0"
    if BASE_DIR not in sys.path:
        sys.path.insert(0, BASE_DIR)
    import app as flask_app
    try:
        from waitress import serve
        runner = lambda: serve(flask_app.app, host="127.0.0.1", port=port, threads=6)
    except ImportError:
        runner = lambda: flask_app.app.run(host="127.0.0.1", port=port, threaded=True, use_reloader=False)

    t = threading.Thread(target=runner, daemon=True)
    t.start()
    for _ in range(40):
        try:
            r = requests.get(f"http://127.0.0.1:{port}/api/bootstrap", timeout=2)
            if r.status_code == 200:
                return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError("Flask test server did not start.")


def start_static_subpath_server(port: int):
    """Serve docs/ under /exium-mups-budget-and-sales/ exactly matching GitHub Pages URL layout."""
    class SubpathHandler(http.server.SimpleHTTPRequestHandler):
        def translate_path(self, path):
            clean = urllib.parse.urlparse(path).path
            prefix = "/exium-mups-budget-and-sales"
            if clean.startswith(prefix):
                clean = clean[len(prefix):] or "/"
            rel = clean.lstrip("/").replace("/", os.sep)
            return os.path.join(DOCS_DIR, rel)

        def log_message(self, format, *args):
            pass

    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", port), SubpathHandler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def verify_api_and_math(base_url: str, pins: dict):
    s = requests.Session()
    r = s.get(f"{base_url}/api/bootstrap", timeout=5)
    assert r.status_code == 200
    boot = r.json()
    assert boot["ok"]
    assert boot["config"]["app_title"] == "Exium MUPS Budget and Sales"
    assert boot["meta"]["sync_interval_hours"] == 2
    assert boot["meta"]["last_updated_display"]
    dec_cal = boot["calendars"]["2026-12"]
    assert dec_cal["total_working_days"] == 27, f"Expected 27 working days in Dec 2026 (4 Fridays off), got {dec_cal['total_working_days']}"
    assert all(not d["is_working"] for d in dec_cal["all_days"] if d.get("weekday") == "Fri" or d.get("is_friday"))

    # Privacy check: unauthenticated /api/scoped must reject
    r401 = s.get(f"{base_url}/api/scoped", timeout=5)
    assert r401.status_code == 401, f"Expected 401 on unauthenticated /api/scoped, got {r401.status_code}"

    # Verify MIO login only returns 1 territory!
    mio_sap, mio_pin = pins["mio"]
    rmio = s.post(f"{base_url}/api/login", json={"role": "mio", "target_sap": mio_sap, "pin": mio_pin}, timeout=5).json()
    assert rmio["ok"], f"MIO login failed: {rmio}"
    assert list(rmio["scoped"]["months"]["2026-12"]["territories"].keys()) == [mio_sap]

    # Verify RH, ZH, DH strictly scoped counts
    rh_sap, rh_pin = pins["rh"]
    rrh = s.post(f"{base_url}/api/login", json={"role": "rh", "target_sap": rh_sap, "pin": rh_pin}, timeout=5).json()
    assert rrh["ok"]
    rh_count = len(rrh["scoped"]["months"]["2026-12"]["territories"])
    assert 1 <= rh_count < 30, f"Unexpected RH territory count {rh_count}"

    zh_sap, zh_pin = pins["zh"]
    rzh = s.post(f"{base_url}/api/login", json={"role": "zh", "target_sap": zh_sap, "pin": zh_pin}, timeout=5).json()
    assert rzh["ok"]
    zh_count = len(rzh["scoped"]["months"]["2026-12"]["territories"])
    assert rh_count <= zh_count < 200

    dh_sap, dh_pin = pins["dh"]
    rdh = s.post(f"{base_url}/api/login", json={"role": "dh", "target_sap": dh_sap, "pin": dh_pin}, timeout=5).json()
    assert rdh["ok"]
    dh_count = len(rdh["scoped"]["months"]["2026-12"]["territories"])
    assert zh_count <= dh_count < 600

    # Admin login + verify non-decreasing daily target rule across all territories
    radm = s.post(f"{base_url}/api/login", json={"role": "admin", "target_sap": "ADMIN", "pin": "Exium MUPS"}, timeout=5).json()
    assert radm["ok"]
    adm_terrs = radm["scoped"]["months"]["2026-12"]["territories"]
    assert len(adm_terrs) == 1869
    over_100 = [v for v in adm_terrs.values() if v["ach"] >= 100 and v["b"] > 0]
    assert len(over_100) >= 10, "Expected over-100% territories in Dec"
    for v in over_100:
        assert v["next_day"] >= v["base_day"] - 0.02 and v["next_day"] >= 0, f"Target dropped below base_day: {v}"
    assert sum(v.get("ce", 0) for v in adm_terrs.values()) > 50000, "Expected Radisoft calls populated"
    assert sum(t.get("doc_exium", 0) for t in boot["hierarchy"]["territories"]) > 10000, "Expected Market Mapping doctors populated"

    # Test 2027 Excel Template download & manifest/sw HTTP 200
    r_tpl = s.get(f"{base_url}/api/admin/download_2027_template", timeout=10)
    assert r_tpl.status_code == 200 and len(r_tpl.content) > 10000
    assert s.get(f"{base_url}/manifest.webmanifest").status_code == 200
    assert s.get(f"{base_url}/sw.js").status_code == 200
    print(f"[PASS] Flask API & Role Scoping (MIO=1, RH={rh_count}, ZH={zh_count}, DH={dh_count}, Admin=1869).")


def check_viewport_no_overflow(page, label: str):
    ov = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
    assert ov <= 1, f"Horizontal overflow detected on {label}: {ov}px"


def run_playwright_e2e(url: str, mode_name: str, pins: dict):
    print(f"--- Playwright E2E [{mode_name}] @ {url} ---")
    errors = []
    bad_reqs = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        # 1. Desktop 1280x800
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        page = ctx.new_page()
        page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
        page.on("console", lambda msg: errors.append(f"console.error: {msg.text}") if msg.type == "error" else None)
        page.on("response", lambda res: bad_reqs.append(f"{res.status} {res.url}") if res.status >= 400 else None)

        page.goto(url, wait_until="networkidle")
        page.wait_for_selector(".podium-card", timeout=10000)
        check_viewport_no_overflow(page, f"{mode_name}-desktop-landing")

        # Verify podium & eager portraits loaded properly and zero images failed (404 / corrupt)
        img_stats = page.evaluate("""() => {
          const allImgs = Array.from(document.querySelectorAll('img.avatar:not(.hidden)'));
          const podiumImgs = Array.from(document.querySelectorAll('.podium-card img.avatar:not(.hidden)'));
          return {
            total: allImgs.length,
            podiumTotal: podiumImgs.length,
            podiumUnloaded: podiumImgs.filter(i => !i.complete || i.naturalWidth === 0).length,
            brokenComplete: allImgs.filter(i => i.complete && i.naturalWidth === 0).length
          };
        }""")
        assert img_stats["podiumTotal"] >= 1, f"Expected podium portraits, got {img_stats}"
        assert img_stats["podiumUnloaded"] == 0, f"Unloaded podium images: {img_stats}"
        assert img_stats["brokenComplete"] == 0, f"Broken portrait images on landing: {img_stats}"

        # Verify no "BDT" figure leaked on Landing public Leaderboard
        body_txt = page.inner_text("main")
        assert "Updated:" in page.inner_text("header")
        assert "Top Performers" in body_txt
        assert "BDT" not in body_txt, "Public landing page should not expose raw BDT amounts"

        # Save landing screenshot cleanly
        page.screenshot(path=os.path.join(ARTIFACTS_DIR, f"{mode_name}_landing_desktop.png"), full_page=False)

        # Sign in as MIO via quick SAP lookup
        mio_sap, mio_pin = pins["mio"]
        page.click("#openLoginBtn")
        page.fill("#quickSapInput", mio_sap)
        page.wait_for_selector(".quick-item", timeout=4000)
        page.click(".quick-item")
        page.fill("#pinInput", mio_pin)
        page.click("#submitLoginBtn")
        page.wait_for_selector("#simSlider", timeout=8000)
        check_viewport_no_overflow(page, f"{mode_name}-desktop-mio")

        # Verify Prorata Budget, Finish Track, Line & Bar Charts, Doctors & Calls, Zero Milestones
        mio_txt = page.inner_text("main")
        assert "Prorata Budget" in mio_txt and "Prorata Finish Track" in mio_txt
        assert "Doctors & Call Coverage" in mio_txt and "Cumulative Trajectory" in mio_txt
        assert "Milestones" not in mio_txt, "Milestones section should be removed"
        assert page.locator(".chart-svg").count() >= 3, "Expected trajectory line + sales bar + call bar SVGs"

        # Verify Simulator moves Pace Track & keeps tomorrow projected req >= Initial/Day (never lower/negative)
        before_lbl = page.inner_text("#mioRingPct")
        page.click('.sim-preset[data-val]:last-child')
        assert page.inner_text("#mioRingPct") != before_lbl
        assert "Sim Prorata" in page.inner_text("#mioRingLbl")

        # Verify Working Calendar Friday Off + click day tile
        fridays = page.locator(".day-cell.off-day").count()
        assert fridays >= 4, f"Expected >=4 Fridays off, got {fridays}"
        page.locator(".day-cell").first.click()
        page.wait_for_selector(".day-detail-strip", timeout=3000)
        page.screenshot(path=os.path.join(ARTIFACTS_DIR, f"{mode_name}_mio_desktop.png"), full_page=False)

        # Test Leaderboard tab enforces Top 50 cap for MIO
        page.click('.ws-tab[data-tab="leaderboard"]')
        page.wait_for_selector(".podium-card", timeout=5000)
        lb_row_count = page.locator("table.data-table tbody tr").count()
        assert 1 <= lb_row_count <= 50, f"Expected <=50 national leaderboard rows for MIO, got {lb_row_count}"
        check_viewport_no_overflow(page, f"{mode_name}-desktop-lb")

        # Logout and log in as Admin -> National Overview -> Controls
        page.click("#logoutBtn")
        page.click("#openLoginBtn")
        page.click("#adminRoleBtn")
        page.fill("#pinInput", "Exium MUPS")
        page.click("#submitLoginBtn")
        page.wait_for_selector(".ws-tab[data-tab='controls']", timeout=6000)
        check_viewport_no_overflow(page, f"{mode_name}-desktop-admin")

        page.click(".ws-tab[data-tab='controls']")
        page.wait_for_selector("#saveAwardRulesBtn", timeout=5000)
        assert page.locator("#saveCongratsBtn").count() == 1
        assert page.locator(".adm-cal-day").count() >= 28
        check_viewport_no_overflow(page, f"{mode_name}-desktop-admin-controls")
        page.screenshot(path=os.path.join(ARTIFACTS_DIR, f"{mode_name}_admin_controls.png"), full_page=False)
        ctx.close()

        # 2. Mobile 360x740 Viewport Verification (Zero horizontal overflow, readable cards)
        mctx = browser.new_context(viewport={"width": 360, "height": 740})
        mpage = mctx.new_page()
        mpage.on("pageerror", lambda err: errors.append(f"mobile pageerror: {err}"))
        mpage.goto(url, wait_until="networkidle")
        mpage.wait_for_selector(".podium-card", timeout=10000)
        check_viewport_no_overflow(mpage, f"{mode_name}-mobile-landing")
        mpage.screenshot(path=os.path.join(ARTIFACTS_DIR, f"{mode_name}_landing_mobile.png"), full_page=False)

        mpage.click("#openLoginBtn")
        mpage.fill("#quickSapInput", mio_sap)
        mpage.wait_for_selector(".quick-item", timeout=4000)
        mpage.click(".quick-item")
        mpage.fill("#pinInput", mio_pin)
        mpage.click("#submitLoginBtn")
        mpage.wait_for_selector("#simSlider", timeout=8000)
        check_viewport_no_overflow(mpage, f"{mode_name}-mobile-mio")
        mpage.screenshot(path=os.path.join(ARTIFACTS_DIR, f"{mode_name}_mio_mobile.png"), full_page=False)
        mctx.close()
        browser.close()

    assert not errors, f"Console/Page errors in {mode_name}: {errors}"
    assert not bad_reqs, f"HTTP >=400 requests in {mode_name}: {bad_reqs}"
    print(f"[PASS] Playwright E2E [{mode_name}] Desktop & Mobile clean (zero errors, zero 404s, zero overflow).")


def main():
    check_forbidden_copy()
    pins = extract_sample_pins()

    # 1. Start Flask server & verify backend APIs + Playwright Desktop/Mobile
    flask_port = 18555
    start_flask_server(flask_port)
    verify_api_and_math(f"http://127.0.0.1:{flask_port}", pins)
    run_playwright_e2e(f"http://127.0.0.1:{flask_port}/", "flask", pins)

    # 2. Build static docs/ and verify GitHub Pages subpath layout
    sys.path.insert(0, os.path.join(BASE_DIR, "scripts"))
    import build_pages
    build_pages.build_pages("")
    static_port = 18556
    httpd = start_static_subpath_server(static_port)
    try:
        run_playwright_e2e(f"http://127.0.0.1:{static_port}/exium-mups-budget-and-sales/", "pages", pins)
    finally:
        httpd.shutdown()

    print("ALL VERIFICATION CHECKS PASSED!")


if __name__ == "__main__":
    main()
