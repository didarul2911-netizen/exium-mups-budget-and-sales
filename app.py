"""Flask backend for Exium MUPS Budget and Sales (Web + PWA + 2-Hour ERP Auto-Sync)."""
import calendar
import datetime
import hashlib
import json
import os
import secrets
import sys
import tempfile
import threading
import time
from datetime import timedelta, timezone

from flask import Flask, jsonify, render_template, request, send_file, session

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SCRIPTS_DIR = os.path.join(BASE_DIR, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import build_pages  # noqa: E402
import import_2027_budgets  # noqa: E402
import sync_erp  # noqa: E402

DATA_DIR = os.path.join(BASE_DIR, "data")
HIERARCHY_PATH = os.path.join(DATA_DIR, "hierarchy.json")
CONFIG_PATH = os.path.join(DATA_DIR, "app_config.json")
SALES_BUNDLE_PATH = os.path.join(DATA_DIR, "sales_bundle.json")
DHAKA_TZ = timezone(timedelta(hours=6))

app = Flask(__name__, static_folder="static", template_folder="templates")
app.secret_key = os.environ.get("FLASK_SECRET_KEY") or secrets.token_hex(24)

_LOCK = threading.Lock()
_CACHE = {"hierarchy": None, "config": None, "bundle": None, "mtimes": {}}
_SYNC_STATE = {"running": False, "last_error": "", "last_trigger": ""}


def _read_json_cached(key: str, path: str) -> dict:
    mtime = os.path.getmtime(path) if os.path.exists(path) else 0
    if _CACHE.get(key) is not None and _CACHE["mtimes"].get(key) == mtime:
        return _CACHE[key]
    if not os.path.exists(path):
        return {}
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    _CACHE[key] = data
    _CACHE["mtimes"][key] = mtime
    return data


def _pin_hash(role: str, target_sap: str, pin: str) -> str:
    return hashlib.sha256(f"EXIUM_SALES:{role}:{target_sap}:{pin}".encode("utf-8")).hexdigest()


def _eval_criteria(rec: dict, rules: dict, terr_meta: dict | None = None) -> tuple[bool, int, int]:
    criteria = rules.get("criteria") or []
    if not criteria:
        return False, 0, 0
    tm = terr_meta or {}
    metric_map = {
        "p_ach_pct": rec.get("p_ach", rec.get("ach", 0)),
        "ach_pct": rec.get("ach", 0),
        "sales": rec.get("s", 0),
        "emp_share_pct": rec.get("emp_pct", 0),
        "emp_sales": rec.get("es", 0),
        "growth_val": rec.get("gr_val", 0),
        "growth_pct": rec.get("gr_pct", 0),
        "days_cleared": rec.get("clr_days", 0),
        "streak": rec.get("streak", 0),
        "best_streak": rec.get("best_streak", 0),
        "calls_total": rec.get("ct", 0),
        "calls_exium": rec.get("ce", 0),
        "calls_p1": rec.get("cp1", 0),
        "calls_uniq": rec.get("cu", 0),
        "cov_pct": rec.get("cov_pct", 0),
        "doc_total": tm.get("doc_total", 0),
        "doc_exium": tm.get("doc_exium", 0),
    }
    hits = 0
    for c in criteria:
        val = float(metric_map.get(c.get("metric", ""), 0))
        tgt = float(c.get("target", 0))
        op = c.get("op", ">=")
        ok = val >= tgt if op == ">=" else val > tgt if op == ">" else val <= tgt if op == "<=" else val == tgt
        if ok:
            hits += 1
    mode = rules.get("match_mode", "ALL")
    met = (hits == len(criteria)) if mode == "ALL" else (hits > 0)
    return met, hits, len(criteria)


def _allowed_territory_saps(auth: dict, hierarchy: dict) -> set[str]:
    role = auth.get("role")
    target = str(auth.get("target_sap") or "")
    terrs = hierarchy.get("territories", [])
    if role == "admin":
        return {t["sap_code"] for t in terrs}
    if role == "dh":
        return {t["sap_code"] for t in terrs if t.get("division_sap") == target}
    if role == "zh":
        return {t["sap_code"] for t in terrs if t.get("zone_sap") == target}
    if role == "rh":
        return {t["sap_code"] for t in terrs if t.get("region_sap") == target}
    if role == "mio":
        return {t["sap_code"] for t in terrs if t.get("sap_code") == target}
    return set()


def _reapply_config_to_bundle(config: dict) -> None:
    """Recompute working calendars, 2027 monthly budgets, and targets in sales_bundle.json."""
    with _LOCK:
        hierarchy = _read_json_cached("hierarchy", HIERARCHY_PATH)
        bundle = _read_json_cached("bundle", SALES_BUNDLE_PATH)
        if not hierarchy or not bundle:
            return
        excluded = set(config.get("excluded_holidays", []))
        budgets_2027 = config.get("budgets_2027", {})
        months = bundle.setdefault("months", {})

        # Update existing months when holidays or manual budgets change
        for ym, mobj in list(months.items()):
            yr, mo = [int(x) for x in ym.split("-")]
            prev_cal = mobj.get("calendar", {})
            posted_day = prev_cal.get("elapsed_working_days", 0)
            # Re-derive latest posted calendar day number from daily array if available
            sample_days = prev_cal.get("all_days", [])
            terrs = mobj.get("territories", {})
            latest_posted = bundle.get("meta", {}).get("latest_posted_date", "")
            last_day_num = 0
            if latest_posted.startswith(ym + "-"):
                last_day_num = int(latest_posted.split("-")[2])
            new_cal = sync_erp.compute_working_calendar(yr, mo, last_day_num, excluded)
            mobj["calendar"] = new_cal
            tot_w = max(new_cal["total_working_days"], 1)
            rem_w = new_cal["remaining_working_days"]
            override_map = budgets_2027.get(ym, {})

            for t in hierarchy.get("territories", []):
                sap = t["sap_code"]
                rec = terrs.get(sap)
                if not rec:
                    continue
                if sap in override_map:
                    rec["b"] = round(float(override_map[sap]), 2)
                full_bud = rec["b"]
                sales = rec["s"]
                if excluded or rec.get("pb", 0) <= 0 or sap in override_map:
                    rec["pb"] = round(full_bud * new_cal["elapsed_working_days"] / tot_w, 2) if full_bud > 0 else 0.0
                prorata_bud = rec.get("pb", 0)
                rec["ach"] = round((sales / full_bud * 100), 1) if full_bud > 0 else 0.0
                rec["p_ach"] = round((sales / prorata_bud * 100), 1) if prorata_bud > 0 else rec["ach"]
                rec["gap"] = max(0.0, round(full_bud - sales, 2))
                rec["base_day"] = round(full_bud / tot_w, 2) if full_bud > 0 else 0.0
                raw_next = (rec["gap"] / rem_w) if rem_w > 0 else rec["gap"]
                # Never drop below initial base_day once >=100% or ahead of pace, never negative
                rec["next_day"] = round(max(rec["base_day"], raw_next), 2) if full_bud > 0 else 0.0

                # Recompute daily cleared count & streak against updated non-Friday/holiday working days
                days_cleared = 0
                cur_streak = 0
                best_streak = 0
                cum_before = 0.0
                w_passed = 0
                daily_vals = rec.get("daily", [])
                for idx, d_meta in enumerate(new_cal["all_days"]):
                    d_val = daily_vals[idx] if idx < len(daily_vals) else 0.0
                    if d_meta["date"] <= latest_posted and d_meta["is_working"] and last_day_num > 0:
                        rem_at_day = max(tot_w - w_passed, 1)
                        raw_req = (full_bud - cum_before) / rem_at_day if full_bud > 0 else 0.0
                        req = max(rec["base_day"], raw_req) if full_bud > 0 else 0.0
                        if full_bud > 0 and d_val >= req * 0.999:
                            days_cleared += 1
                            cur_streak += 1
                            best_streak = max(best_streak, cur_streak)
                        else:
                            cur_streak = 0
                        w_passed += 1
                    cum_before += d_val
                rec["clr_days"] = days_cleared
                rec["streak"] = cur_streak
                rec["best_streak"] = best_streak

        # Add/refresh 2027 months with imported budgets
        for b_ym, b_map in budgets_2027.items():
            if b_ym in months or not b_map:
                continue
            b_yr, b_mo = [int(x) for x in b_ym.split("-")]
            b_cal = sync_erp.compute_working_calendar(b_yr, b_mo, 0, excluded)
            tot_w = max(b_cal["total_working_days"], 1)
            b_terrs = {}
            for t in hierarchy.get("territories", []):
                sap = t["sap_code"]
                fb = float(b_map.get(sap, 0.0))
                b_terrs[sap] = {
                    "b": round(fb, 2),
                    "pb": 0.0,
                    "s": 0.0,
                    "pm": 0.0,
                    "es": 0.0,
                    "xs": 0.0,
                    "ach": 0.0,
                    "p_ach": 0.0,
                    "gap": round(fb, 2),
                    "base_day": round(fb / tot_w, 2),
                    "next_day": round(fb / tot_w, 2),
                    "emp_pct": 0.0,
                    "gr_val": 0.0,
                    "gr_pct": 0.0,
                    "clr_days": 0,
                    "streak": 0,
                    "best_streak": 0,
                    "ct": 0,
                    "ce": 0,
                    "cp1": 0,
                    "cu": 0,
                    "cov_pct": 0.0,
                    "skus": [0, 0, 0, 0, 0],
                    "sku_buds": [0, 0, 0, 0, 0],
                    "daily": [0.0] * len(b_cal["all_days"]),
                    "daily_calls": [0] * len(b_cal["all_days"]),
                }
            months[b_ym] = {"calendar": b_cal, "territories": b_terrs}

        bundle["meta"]["sync_interval_hours"] = config.get("sync_interval_hours", 2)
        with open(SALES_BUNDLE_PATH, "w", encoding="utf-8") as f:
            json.dump(bundle, f, separators=(",", ":"))
        _CACHE["mtimes"].pop("bundle", None)


def _run_sync_job(trigger: str = "auto"):
    with _LOCK:
        if _SYNC_STATE["running"]:
            return False
        _SYNC_STATE["running"] = True
        _SYNC_STATE["last_trigger"] = trigger
        _SYNC_STATE["last_error"] = ""
    try:
        sync_erp.main()
        if os.environ.get("EXIUM_REBUILD_PAGES_ON_SYNC", "1") == "1":
            build_pages.build_pages(os.environ.get("EXIUM_DEFAULT_CLOUD_URL", ""))
        _CACHE["mtimes"].clear()
        return True
    except Exception as exc:
        _SYNC_STATE["last_error"] = str(exc)
        return False
    finally:
        with _LOCK:
            _SYNC_STATE["running"] = False


def _scheduler_loop():
    while True:
        try:
            time.sleep(60)
            cfg = _read_json_cached("config", CONFIG_PATH)
            interval_sec = max(1, int(cfg.get("sync_interval_hours", 2))) * 3600
            bundle = _read_json_cached("bundle", SALES_BUNDLE_PATH)
            iso = bundle.get("meta", {}).get("last_updated_iso")
            if not iso:
                _run_sync_job("scheduler")
                continue
            last_dt = datetime.datetime.fromisoformat(iso)
            age = (datetime.datetime.now(DHAKA_TZ) - last_dt).total_seconds()
            if age >= interval_sec:
                _run_sync_job("scheduler")
        except Exception:
            pass


@app.route("/")
def index():
    cfg = _read_json_cached("config", CONFIG_PATH)
    app_title = cfg.get("app_title", "Exium MUPS Budget and Sales")
    return render_template("index.html", app_title=app_title)


@app.route("/manifest.webmanifest")
def manifest():
    cfg = _read_json_cached("config", CONFIG_PATH)
    app_title = cfg.get("app_title", "Exium MUPS Budget and Sales")
    return jsonify(
        {
            "name": app_title,
            "short_name": "Exium MUPS",
            "description": "Exium (EXM + EMP) monthly budget, daily targets, and performance leaderboard",
            "start_url": "/",
            "scope": "/",
            "display": "standalone",
            "background_color": "#f4f6fb",
            "theme_color": "#2563eb",
            "icons": [
                {"src": "/static/img/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
                {"src": "/static/img/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
            ],
        }
    )


@app.route("/sw.js")
def service_worker():
    sw_path = os.path.join(BASE_DIR, "static", "js", "sw.js")
    resp = send_file(sw_path, mimetype="application/javascript")
    resp.headers["Cache-Control"] = "no-cache"
    resp.headers["Service-Worker-Allowed"] = "/"
    return resp


def _build_leaderboard_and_calendars(bundle: dict, config: dict, hierarchy: dict | None = None) -> tuple[dict, dict]:
    """Build public leaderboard (without raw BDT amounts) and working calendars per month."""
    leaderboard_by_month = {}
    calendars = {}
    award_rules = config.get("award_rules", {})
    h_map = {t["sap_code"]: t for t in (hierarchy or {}).get("territories", [])}
    for ym, mobj in bundle.get("months", {}).items():
        calendars[ym] = mobj.get("calendar", {})
        rules = award_rules.get(ym, {})
        rows = []
        for sap, rec in mobj.get("territories", {}).items():
            if rec.get("b", 0) <= 0 and rec.get("s", 0) <= 0:
                continue
            met, hits, total_rules = _eval_criteria(rec, rules, h_map.get(sap))
            rows.append(
                {
                    "sap": sap,
                    "ach": rec.get("ach", 0),
                    "p_ach": rec.get("p_ach", rec.get("ach", 0)),
                    "emp_pct": rec.get("emp_pct", 0),
                    "gr_pct": rec.get("gr_pct", 0),
                    "clr_days": rec.get("clr_days", 0),
                    "streak": rec.get("streak", 0),
                    "best_streak": rec.get("best_streak", 0),
                    "ct": rec.get("ct", 0),
                    "ce": rec.get("ce", 0),
                    "cu": rec.get("cu", 0),
                    "cov_pct": rec.get("cov_pct", 0),
                    "award_met": met,
                    "award_hits": hits,
                    "award_total": total_rules,
                }
            )
        rows.sort(key=lambda r: (-r["p_ach"], -r["emp_pct"], -r["clr_days"]))
        leaderboard_by_month[ym] = rows
    return leaderboard_by_month, calendars


@app.route("/api/bootstrap")
def api_bootstrap():
    hierarchy = _read_json_cached("hierarchy", HIERARCHY_PATH)
    config = _read_json_cached("config", CONFIG_PATH)
    bundle = _read_json_cached("bundle", SALES_BUNDLE_PATH)

    public_config = {
        "app_title": config.get("app_title", "Exium MUPS Budget and Sales"),
        "brand_subtitle": config.get("brand_subtitle", "Exium (EXM + EMP)"),
        "sync_interval_hours": config.get("sync_interval_hours", 2),
        "top_leaderboard_limit": config.get("top_leaderboard_limit", 50),
        "excluded_holidays": config.get("excluded_holidays", []),
        "award_rules": config.get("award_rules", {}),
        "congrats_rules": config.get("congrats_rules", {"enabled": True, "title": "Target Achievement Congratulations", "match_mode": "ALL", "criteria": [{"id": "cg1", "label": "Full Month Budget Ach %", "metric": "ach_pct", "op": ">=", "target": 100}]}),
    }

    leaderboard_by_month, calendars = _build_leaderboard_and_calendars(bundle, config, hierarchy)

    return jsonify(
        {
            "ok": True,
            "config": public_config,
            "meta": bundle.get("meta", {}),
            "hierarchy": hierarchy,
            "calendars": calendars,
            "leaderboard": leaderboard_by_month,
            "sync_state": _SYNC_STATE,
            "session": session.get("auth"),
        }
    )


@app.route("/api/login", methods=["POST"])
def api_login():
    payload = request.get_json(force=True, silent=True) or {}
    role = str(payload.get("role", "")).strip()
    target_sap = str(payload.get("target_sap", "")).strip()
    pin = str(payload.get("pin", "")).strip()

    hierarchy = _read_json_cached("hierarchy", HIERARCHY_PATH)
    if not hierarchy:
        return jsonify({"ok": False, "error": "Hierarchy unavailable"}), 500

    auth = None
    if role == "admin":
        if _pin_hash("ADMIN", "NATIONAL", pin) != hierarchy.get("admin_hash"):
            return jsonify({"ok": False, "error": "Invalid credentials"}), 401
        auth = {"role": "admin", "target_sap": "ADMIN", "name": "National Admin", "title": "Exium MUPS", "sap_pic": "", "has_pic": False}
    elif role in ("dh", "zh", "rh", "mio"):
        bucket = {"dh": "divisions", "zh": "zones", "rh": "regions", "mio": "territories"}[role]
        match = next((item for item in hierarchy.get(bucket, []) if str(item.get("sap_code")) == target_sap), None)
        if not match or _pin_hash(role.upper(), target_sap, pin) != match.get("pin_hash"):
            return jsonify({"ok": False, "error": "Invalid PIN"}), 401
        if role == "mio":
            auth = {
                "role": "mio",
                "target_sap": target_sap,
                "name": match.get("mio_name") or match.get("name"),
                "title": f"{match.get('name')} ({match.get('code')})",
                "sap_pic": match.get("mio_sap", ""),
                "has_pic": bool(match.get("has_pic")),
            }
        else:
            auth = {
                "role": role,
                "target_sap": target_sap,
                "name": match.get("head_name") or match.get("name"),
                "title": match.get("name"),
                "sap_pic": match.get("head_sap", ""),
                "has_pic": bool(match.get("has_pic")),
            }
    else:
        return jsonify({"ok": False, "error": "Unsupported role"}), 400

    session["auth"] = auth
    return jsonify({"ok": True, "session": auth, "scoped": _build_scoped_payload(auth)})


def _build_scoped_payload(auth: dict) -> dict:
    hierarchy = _read_json_cached("hierarchy", HIERARCHY_PATH)
    bundle = _read_json_cached("bundle", SALES_BUNDLE_PATH)
    config = _read_json_cached("config", CONFIG_PATH)
    allowed = _allowed_territory_saps(auth, hierarchy)
    scoped_months = {}
    for ym, mobj in bundle.get("months", {}).items():
        scoped_months[ym] = {
            "calendar": mobj.get("calendar", {}),
            "territories": {sap: rec for sap, rec in mobj.get("territories", {}).items() if sap in allowed},
        }
    out = {"months": scoped_months}
    if auth.get("role") == "admin":
        out["budgets_2027"] = config.get("budgets_2027", {})
    return out


@app.route("/api/scoped")
def api_scoped():
    auth = session.get("auth")
    if not auth:
        return jsonify({"ok": False, "error": "Authentication required"}), 401
    return jsonify({"ok": True, "session": auth, "scoped": _build_scoped_payload(auth)})


@app.route("/api/logout", methods=["POST"])
def api_logout():
    session.pop("auth", None)
    return jsonify({"ok": True})


@app.route("/api/admin/config", methods=["POST"])
def api_admin_config():
    auth = session.get("auth")
    if not auth or auth.get("role") != "admin":
        return jsonify({"ok": False, "error": "Admin access required"}), 403
    payload = request.get_json(force=True, silent=True) or {}
    cfg = _read_json_cached("config", CONFIG_PATH)
    for key in ("app_title", "brand_subtitle", "excluded_holidays", "award_rules", "congrats_rules", "top_leaderboard_limit", "budgets_2027", "sync_interval_hours"):
        if key in payload:
            cfg[key] = payload[key]
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2, ensure_ascii=False)
    _CACHE["mtimes"].pop("config", None)
    _reapply_config_to_bundle(cfg)
    if os.environ.get("EXIUM_REBUILD_PAGES_ON_SYNC", "1") == "1":
        build_pages.build_pages(os.environ.get("EXIUM_DEFAULT_CLOUD_URL", ""))
    hierarchy = _read_json_cached("hierarchy", HIERARCHY_PATH)
    bundle = _read_json_cached("bundle", SALES_BUNDLE_PATH)
    lb, _ = _build_leaderboard_and_calendars(bundle, cfg, hierarchy)
    return jsonify({"ok": True, "config": cfg, "scoped": _build_scoped_payload(auth), "leaderboard": lb})


@app.route("/api/admin/download_2027_template")
def api_download_2027_template():
    auth = session.get("auth")
    if not auth or auth.get("role") != "admin":
        return jsonify({"ok": False, "error": "Admin access required"}), 403
    path = import_2027_budgets.export_template(prefill_from_active=True)
    return send_file(path, as_attachment=True, download_name="Exium_2027_Monthly_Budgets_Template.xlsx")


@app.route("/api/admin/upload_2027_budgets", methods=["POST"])
def api_upload_2027_budgets():
    auth = session.get("auth")
    if not auth or auth.get("role") != "admin":
        return jsonify({"ok": False, "error": "Admin access required"}), 403
    if "file" not in request.files:
        return jsonify({"ok": False, "error": "No workbook uploaded"}), 400
    fobj = request.files["file"]
    with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tmp:
        fobj.save(tmp.name)
        tmp_path = tmp.name
    try:
        res = import_2027_budgets.import_budgets_xlsx(tmp_path)
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
    _CACHE["mtimes"].pop("config", None)
    cfg = _read_json_cached("config", CONFIG_PATH)
    _reapply_config_to_bundle(cfg)
    hierarchy = _read_json_cached("hierarchy", HIERARCHY_PATH)
    bundle = _read_json_cached("bundle", SALES_BUNDLE_PATH)
    lb, _ = _build_leaderboard_and_calendars(bundle, cfg, hierarchy)
    return jsonify({"ok": True, **res, "config": cfg, "scoped": _build_scoped_payload(auth), "leaderboard": lb})


@app.route("/api/admin/sync_now", methods=["POST"])
def api_admin_sync_now():
    auth = session.get("auth")
    if not auth or auth.get("role") != "admin":
        return jsonify({"ok": False, "error": "Admin access required"}), 403
    threading.Thread(target=_run_sync_job, args=("manual",), daemon=True).start()
    return jsonify({"ok": True, "started": True, "sync_state": _SYNC_STATE})


def start_background_scheduler():
    if os.environ.get("EXIUM_DISABLE_SCHEDULER") == "1":
        return
    t = threading.Thread(target=_scheduler_loop, daemon=True)
    t.start()


start_background_scheduler()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5055"))
    print(f"Serving Exium MUPS Budget and Sales on http://127.0.0.1:{port}", flush=True)
    try:
        from waitress import serve
        serve(app, host="0.0.0.0", port=port, threads=6)
    except ImportError:
        app.run(host="0.0.0.0", port=port, threaded=True, use_reloader=False)
