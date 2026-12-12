"""Sync live Exium (EXM + EMP) sales & budgets from ERP every 2 hours and compile static/web data bundles."""
import calendar
import datetime
import json
import os
import socket
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import timedelta, timezone

import requests
from bs4 import BeautifulSoup

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
HIERARCHY_PATH = os.path.join(DATA_DIR, "hierarchy.json")
CONFIG_PATH = os.path.join(DATA_DIR, "app_config.json")
SALES_BUNDLE_PATH = os.path.join(DATA_DIR, "sales_bundle.json")

DHAKA_TZ = timezone(timedelta(hours=6))

ERP_USER = os.environ.get("EXIUM_ERP_USER", "19020")
ERP_PASS = os.environ.get("EXIUM_ERP_PASS", "Rs@123")
ERP_IP = os.environ.get("EXIUM_ERP_IP", "119.148.9.185")

_orig_getaddrinfo = socket.getaddrinfo


def _custom_getaddrinfo(host, port, *args, **kwargs):
    if host == "rcrm.radiant.com.bd":
        try:
            return _orig_getaddrinfo(ERP_IP, port, *args, **kwargs)
        except Exception:
            pass
    return _orig_getaddrinfo(host, port, *args, **kwargs)


socket.getaddrinfo = _custom_getaddrinfo

SKU_META = [
    {"code": "14000302", "name": "Exium MUPS FC Tab 20mg (80s)", "short": "MUPS 20mg", "brand": "EMP", "tp": 659.67},
    {"code": "14000303", "name": "Exium MUPS FC Tab 40mg (40s)", "short": "MUPS 40mg", "brand": "EMP", "tp": 494.75},
    {"code": "14000023", "name": "Exium Cap 20mg (100s)", "short": "Cap 20mg", "brand": "EXM", "tp": 674.66},
    {"code": "14000656", "name": "Exium Cap 40mg (60s)", "short": "Cap 40mg", "brand": "EXM", "tp": 539.73},
    {"code": "14000025", "name": "Exium Inj 40mg IV (1s)", "short": "Inj 40mg", "brand": "EXM", "tp": 89.96},
]
SKU_BY_NAME = {s["name"]: i for i, s in enumerate(SKU_META)}

DEFAULT_CONFIG = {
    "app_title": "Exium MUPS Budget and Sales",
    "brand_subtitle": "Exium (EXM + EMP)",
    "sync_interval_hours": 2,
    "excluded_holidays": [],  # YYYY-MM-DD strings excluded in addition to Fridays
    "award_rules": {
        "2026-12": {
            "award_title": "December Excellence Award",
            "reward_label": "3,000 Award",
            "match_mode": "ALL",
            "criteria": [
                {"id": "c1", "label": "Exium Ach %", "metric": "ach_pct", "op": ">=", "target": 100},
                {"id": "c2", "label": "Sales Growth vs Last Month", "metric": "growth_val", "op": ">=", "target": 20000},
                {"id": "c3", "label": "Daily Requirement Cleared Days", "metric": "days_cleared", "op": ">=", "target": 12},
            ],
        },
        "2027-01": {
            "award_title": "January 2027 MIO Award",
            "reward_label": "3,000 Award",
            "match_mode": "ALL",
            "criteria": [
                {"id": "c1", "label": "Exium Ach %", "metric": "ach_pct", "op": ">=", "target": 100},
                {"id": "c2", "label": "Exium MUPS (EMP) Share %", "metric": "emp_share_pct", "op": ">=", "target": 60},
                {"id": "c3", "label": "Daily Requirement Cleared Days", "metric": "days_cleared", "op": ">=", "target": 14},
            ],
        },
    },
    "budgets_2027": {},  # { "YYYY-MM": { "<sap_area_code>": full_month_budget_bdt } }
}


def load_or_init_config() -> dict:
    if os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            cfg = json.load(f)
        for k, v in DEFAULT_CONFIG.items():
            cfg.setdefault(k, v)
        return cfg
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(DEFAULT_CONFIG, f, indent=2, ensure_ascii=False)
    return dict(DEFAULT_CONFIG)


def erp_login_session() -> tuple[requests.Session, str]:
    login_url = "https://rcrm.radiant.com.bd/Account/LogOn"
    sales_url = "https://rcrm.radiant.com.bd/Sales/SalesByFFByPrdSAP2"
    sess = requests.Session()
    sess.headers.update({"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"})
    r = sess.get(login_url, timeout=20)
    r.raise_for_status()
    tok = BeautifulSoup(r.text, "html.parser").find("input", {"name": "__RequestVerificationToken"})["value"]
    sess.post(
        login_url,
        data={"UserName": ERP_USER, "Password": ERP_PASS, "__RequestVerificationToken": tok},
        timeout=20,
    )
    p = sess.get(sales_url, timeout=25)
    p.raise_for_status()
    ftok = BeautifulSoup(p.text, "html.parser").find("input", {"name": "__RequestVerificationToken"})["value"]
    return sess, ftok


def parse_float(val: str) -> float:
    try:
        return float((val or "0").replace(",", "").strip() or 0)
    except ValueError:
        return 0.0


def fetch_erp_range(sess: requests.Session, ftok: str, start_str: str, end_str: str, brand_code: str) -> list[dict]:
    sales_url = "https://rcrm.radiant.com.bd/Sales/SalesByFFByPrdSAP2"
    for attempt in range(1, 4):
        try:
            res = sess.post(
                sales_url,
                data={
                    "Start": start_str,
                    "End": end_str,
                    "Level": "TERRITORY",
                    "Team": "A",
                    "Brand": brand_code,
                    "__RequestVerificationToken": ftok,
                },
                timeout=90,
            )
            sp = BeautifulSoup(res.text, "html.parser")
            tbl = sp.find("table", {"id": "customers"})
            rows = tbl.find_all("tr") if tbl else []
            if len(rows) <= 1:
                return []

            headers = [th.get_text(strip=True).lower() for th in rows[0].find_all(["th", "td"])]
            idx_wa = 1
            idx_prod = 2
            idx_bud_qty = 3
            idx_bud_val = 4
            idx_pro_val = 6
            idx_sal_qty = 9
            idx_sal_val = 10
            idx_prvm_val = 12

            for i, h in enumerate(headers):
                if h == "work area":
                    idx_wa = i
                elif h == "product name":
                    idx_prod = i
                elif h == "bud.qty":
                    idx_bud_qty = i
                elif h == "bud.value":
                    idx_bud_val = i
                elif "pro.bud" in h and "val" in h:
                    idx_pro_val = i
                elif h == "sales qty":
                    idx_sal_qty = i
                elif h == "sales value":
                    idx_sal_val = i
                elif h == "sales value prvm":
                    idx_prvm_val = i

            parsed = []
            for tr in rows[1:]:
                cells = [td.get_text(strip=True) for td in tr.find_all(["td", "th"])]
                if len(cells) <= max(idx_wa, idx_prod, idx_bud_val, idx_sal_val, idx_prvm_val):
                    continue
                wa = cells[idx_wa]
                prod = cells[idx_prod]
                if not wa or not prod:
                    continue
                if " - " in wa:
                    t_code, t_name = [x.strip() for x in wa.split(" - ", 1)]
                elif "-" in wa and wa.split("-", 1)[0].strip().isdigit():
                    t_code, t_name = [x.strip() for x in wa.split("-", 1)]
                else:
                    t_code, t_name = wa.strip(), wa.strip()

                parsed.append({
                    "code": t_code,
                    "name": t_name,
                    "product": prod,
                    "brand": brand_code,
                    "bud_qty": parse_float(cells[idx_bud_qty]),
                    "bud_val": parse_float(cells[idx_bud_val]),
                    "pro_val": parse_float(cells[idx_pro_val]),
                    "sal_qty": parse_float(cells[idx_sal_qty]),
                    "sal_val": parse_float(cells[idx_sal_val]),
                    "prvm_val": parse_float(cells[idx_prvm_val]),
                })
            return parsed
        except Exception as exc:
            if attempt == 3:
                print(f"[!] ERP query failed ({brand_code} {start_str}..{end_str}): {exc}", flush=True)
                return []
            time.sleep(2 * attempt)
    return []


def compute_working_calendar(year: int, month: int, ref_day: int, excluded_holidays: set[str]) -> dict:
    _, last_day = calendar.monthrange(year, month)
    working_days = []
    all_days = []
    for day in range(1, last_day + 1):
        d = datetime.date(year, month, day)
        d_str = d.strftime("%Y-%m-%d")
        is_friday = d.weekday() == 4
        is_holiday = d_str in excluded_holidays
        is_working = (not is_friday) and (not is_holiday)
        all_days.append({
            "date": d_str,
            "day": day,
            "weekday": d.strftime("%a"),
            "is_friday": is_friday,
            "is_holiday": is_holiday,
            "is_working": is_working,
        })
        if is_working:
            working_days.append(d_str)

    ref_str = datetime.date(year, month, min(ref_day, last_day)).strftime("%Y-%m-%d")
    elapsed_days = [d for d in working_days if d <= ref_str]
    remaining_days = [d for d in working_days if d > ref_str]
    return {
        "year": year,
        "month": month,
        "ym": f"{year:04d}-{month:02d}",
        "total_working_days": len(working_days),
        "elapsed_working_days": len(elapsed_days),
        "remaining_working_days": len(remaining_days),
        "working_days": working_days,
        "all_days": all_days,
    }


def main():
    t0 = time.time()
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(HIERARCHY_PATH, "r", encoding="utf-8") as f:
        hierarchy = json.load(f)
    config = load_or_init_config()

    # Map SAPAreaCode & normalized name -> canonical SAPAreaCode in FF List
    sap_set = {t["sap_code"] for t in hierarchy["territories"]}
    name_to_sap = {t["name"].strip().lower(): t["sap_code"] for t in hierarchy["territories"]}

    def resolve_sap(code: str, name: str) -> str:
        c = (code or "").strip()
        if c in sap_set:
            return c
        n = (name or "").strip().lower()
        return name_to_sap.get(n, c)

    now_dhaka = datetime.datetime.now(DHAKA_TZ)
    today = now_dhaka.date()
    yesterday = today - timedelta(days=1)

    # Active tracking month is today's month (unless day==1 morning before yesterday sync -> handle cleanly)
    active_year, active_month = today.year, today.month
    ym = f"{active_year:04d}-{active_month:02d}"
    month_start = today.replace(day=1)
    start_str = month_start.strftime("%Y-%m-%d")
    today_str = today.strftime("%Y-%m-%d")

    print(f"=== Syncing Exium (EMP + EXM) ERP Data @ {now_dhaka.strftime('%d-%b-%Y %I:%M %p')} ===", flush=True)
    sess, ftok = erp_login_session()

    # 1. Fetch MTD (Start=month_start, End=today_str) for EMP and EXM
    mtd_rows = []
    for b in ("EMP", "EXM"):
        rows = fetch_erp_range(sess, ftok, start_str, today_str, b)
        print(f"  MTD [{b}] ({start_str}..{today_str}): {len(rows)} rows", flush=True)
        mtd_rows.extend(rows)

    if not mtd_rows:
        raise RuntimeError("No ERP MTD rows retrieved; aborting sync to preserve existing snapshot.")

    # Aggregate MTD per territory + SKU
    terr_mtd = defaultdict(lambda: {
        "bud": 0.0,
        "pro_bud": 0.0,
        "sales": 0.0,
        "prvm": 0.0,
        "emp_bud": 0.0,
        "emp_sales": 0.0,
        "exm_bud": 0.0,
        "exm_sales": 0.0,
        "skus": [0.0] * 5,  # [sales per SKU]
        "sku_buds": [0.0] * 5,
    })

    for r in mtd_rows:
        sap = resolve_sap(r["code"], r["name"])
        rec = terr_mtd[sap]
        rec["bud"] += r["bud_val"]
        rec["pro_bud"] += r["pro_val"]
        rec["sales"] += r["sal_val"]
        rec["prvm"] += r["prvm_val"]
        if r["brand"] == "EMP":
            rec["emp_bud"] += r["bud_val"]
            rec["emp_sales"] += r["sal_val"]
        else:
            rec["exm_bud"] += r["bud_val"]
            rec["exm_sales"] += r["sal_val"]
        s_idx = SKU_BY_NAME.get(r["product"])
        if s_idx is not None:
            rec["skus"][s_idx] += r["sal_val"]
            rec["sku_buds"][s_idx] += r["bud_val"]

    # 2. Daily per-day sales cache for the active month
    daily_path = os.path.join(DATA_DIR, f"daily_history_{ym.replace('-', '_')}.json")
    daily_hist = {}
    if os.path.exists(daily_path):
        with open(daily_path, "r", encoding="utf-8") as f:
            daily_hist = json.load(f)

    # Determine which dates need fetching (uncached days, plus yesterday & today)
    refresh_dates = []
    cur = month_start
    while cur <= today:
        ds = cur.strftime("%Y-%m-%d")
        if ds not in daily_hist or cur >= yesterday:
            refresh_dates.append(ds)
        cur += timedelta(days=1)

    if refresh_dates:
        print(f"  Fetching daily slices for {len(refresh_dates)} day(s): {refresh_dates[0]} .. {refresh_dates[-1]}", flush=True)

        def fetch_day(ds: str):
            s_local, tok_local = erp_login_session()
            day_map = defaultdict(float)
            for b in ("EMP", "EXM"):
                for r in fetch_erp_range(s_local, tok_local, ds, ds, b):
                    sap = resolve_sap(r["code"], r["name"])
                    if r["sal_val"] != 0:
                        day_map[sap] += r["sal_val"]
            return ds, {k: round(v, 2) for k, v in day_map.items()}

        with ThreadPoolExecutor(max_workers=4) as ex:
            futs = [ex.submit(fetch_day, ds) for ds in refresh_dates]
            for fut in as_completed(futs):
                ds, dmap = fut.result()
                daily_hist[ds] = dmap
                tot_day = sum(dmap.values())
                print(f"    {ds}: {len(dmap)} active territories | Total Sales = {tot_day:,.0f}", flush=True)

        with open(daily_path, "w", encoding="utf-8") as f:
            json.dump(daily_hist, f, separators=(",", ":"))

    # Determine latest date that actually has posted sales (> 0) so Today vs Yesterday math stays exact
    posted_dates = sorted([d for d, m in daily_hist.items() if sum(m.values()) > 0])
    latest_posted_date = posted_dates[-1] if posted_dates else today_str
    latest_posted_day = int(latest_posted_date.split("-")[2])

    excluded = set(config.get("excluded_holidays", []))
    cal_info = compute_working_calendar(active_year, active_month, latest_posted_day, excluded)

    # Check if Admin provided 2027 override budgets for active month
    manual_month_budgets = config.get("budgets_2027", {}).get(ym, {})

    # Build clean per-territory payload for the active month
    terr_records = {}
    for t in hierarchy["territories"]:
        sap = t["sap_code"]
        m = terr_mtd.get(sap)
        full_bud = float(manual_month_budgets.get(sap, m["bud"] if m else 0.0))
        sales = round(m["sales"], 2) if m else 0.0
        prvm = round(m["prvm"], 2) if m else 0.0
        emp_sales = round(m["emp_sales"], 2) if m else 0.0
        exm_sales = round(m["exm_sales"], 2) if m else 0.0

        # Build compact daily sales array aligned with cal_info["all_days"]
        day_sales_list = []
        days_cleared = 0
        cur_streak = 0
        best_streak = 0
        cum_before = 0.0
        total_w = max(cal_info["total_working_days"], 1)
        base_daily_avg = full_bud / total_w if full_bud > 0 else 0.0

        w_passed = 0
        for d_meta in cal_info["all_days"]:
            ds = d_meta["date"]
            d_val = round(daily_hist.get(ds, {}).get(sap, 0.0), 2)
            day_sales_list.append(d_val)
            if ds <= latest_posted_date and d_meta["is_working"]:
                rem_w_at_day = max(total_w - w_passed, 1)
                day_req = max(0.0, (full_bud - cum_before) / rem_w_at_day) if full_bud > 0 else 0.0
                if full_bud > 0 and d_val >= day_req * 0.999:
                    days_cleared += 1
                    cur_streak += 1
                    if cur_streak > best_streak:
                        best_streak = cur_streak
                elif day_req == 0 and d_val > 0:
                    days_cleared += 1
                    cur_streak += 1
                    best_streak = max(best_streak, cur_streak)
                else:
                    cur_streak = 0
                w_passed += 1
            cum_before += d_val

        ach_pct = round((sales / full_bud * 100), 1) if full_bud > 0 else 0.0
        rem_gap = max(0.0, round(full_bud - sales, 2))
        rem_days = cal_info["remaining_working_days"]
        next_day_req = round(rem_gap / rem_days, 2) if rem_days > 0 else rem_gap
        emp_share_pct = round((emp_sales / sales * 100), 1) if sales > 0 else 0.0
        growth_val = round(sales - prvm, 2)
        growth_pct = round(((sales - prvm) / prvm * 100), 1) if prvm > 0 else 0.0

        terr_records[sap] = {
            "b": round(full_bud, 2),
            "pb": round(m["pro_bud"], 2) if m else 0.0,
            "s": sales,
            "pm": prvm,
            "es": emp_sales,
            "xs": exm_sales,
            "ach": ach_pct,
            "gap": rem_gap,
            "base_day": round(base_daily_avg, 2),
            "next_day": next_day_req,
            "emp_pct": emp_share_pct,
            "gr_val": growth_val,
            "gr_pct": growth_pct,
            "clr_days": days_cleared,
            "streak": cur_streak,
            "best_streak": best_streak,
            "skus": [round(x, 2) for x in m["skus"]] if m else [0, 0, 0, 0, 0],
            "sku_buds": [round(x, 2) for x in m["sku_buds"]] if m else [0, 0, 0, 0, 0],
            "daily": day_sales_list,
        }

    bundle = {
        "meta": {
            "last_updated_iso": now_dhaka.isoformat(),
            "last_updated_display": now_dhaka.strftime("%d-%b-%Y %I:%M %p"),
            "active_ym": ym,
            "active_month_label": datetime.date(active_year, active_month, 1).strftime("%B %Y"),
            "latest_posted_date": latest_posted_date,
            "sync_interval_hours": config.get("sync_interval_hours", 2),
            "skus": SKU_META,
        },
        "months": {
            ym: {
                "calendar": cal_info,
                "territories": terr_records,
            }
        },
    }

    # Include any preloaded 2027 budget months from config["budgets_2027"]
    for b_ym, b_map in config.get("budgets_2027", {}).items():
        if b_ym in bundle["months"] or not b_map:
            continue
        b_yr, b_mo = [int(x) for x in b_ym.split("-")]
        b_cal = compute_working_calendar(b_yr, b_mo, 0, excluded)
        b_terrs = {}
        tot_w = max(b_cal["total_working_days"], 1)
        for t in hierarchy["territories"]:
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
                "gap": round(fb, 2),
                "base_day": round(fb / tot_w, 2),
                "next_day": round(fb / tot_w, 2),
                "emp_pct": 0.0,
                "gr_val": 0.0,
                "gr_pct": 0.0,
                "clr_days": 0,
                "streak": 0,
                "best_streak": 0,
                "skus": [0, 0, 0, 0, 0],
                "sku_buds": [0, 0, 0, 0, 0],
                "daily": [0.0] * len(b_cal["all_days"]),
            }
        bundle["months"][b_ym] = {"calendar": b_cal, "territories": b_terrs}

    with open(SALES_BUNDLE_PATH, "w", encoding="utf-8") as f:
        json.dump(bundle, f, separators=(",", ":"))

    tot_b = sum(v["b"] for v in terr_records.values())
    tot_s = sum(v["s"] for v in terr_records.values())
    print(
        f"Sync complete in {time.time() - t0:.1f}s | {ym}: Budget={tot_b:,.0f} BDT, Sales={tot_s:,.0f} BDT "
        f"({(tot_s/tot_b*100) if tot_b else 0:.1f}%), Latest Posted={latest_posted_date}, Working Days={cal_info['elapsed_working_days']}/{cal_info['total_working_days']}",
        flush=True,
    )


if __name__ == "__main__":
    main()
