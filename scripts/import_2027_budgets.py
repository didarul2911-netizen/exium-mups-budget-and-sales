"""Generate and import clean 2027 12-month territory budget templates (.xlsx)."""
import argparse
import json
import os
import sys

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
HIERARCHY_PATH = os.path.join(DATA_DIR, "hierarchy.json")
CONFIG_PATH = os.path.join(DATA_DIR, "app_config.json")
SALES_BUNDLE_PATH = os.path.join(DATA_DIR, "sales_bundle.json")
DEFAULT_TEMPLATE_PATH = os.path.join(DATA_DIR, "Exium_2027_Monthly_Budgets_Template.xlsx")

MONTHS_2027 = [f"2027-{m:02d}" for m in range(1, 13)]


def export_template(out_path: str = DEFAULT_TEMPLATE_PATH, prefill_from_active: bool = False) -> str:
    """Write a formatted Excel workbook with all 1,869 territories and Jan-Dec 2027 budget columns."""
    with open(HIERARCHY_PATH, "r", encoding="utf-8") as f:
        hierarchy = json.load(f)
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        config = json.load(f)

    active_budgets = {}
    if prefill_from_active and os.path.exists(SALES_BUNDLE_PATH):
        with open(SALES_BUNDLE_PATH, "r", encoding="utf-8") as f:
            bundle = json.load(f)
        active_ym = bundle.get("meta", {}).get("active_ym", "")
        active_budgets = {
            sap: rec.get("b", 0)
            for sap, rec in bundle.get("months", {}).get(active_ym, {}).get("territories", {}).items()
        }

    reg_map = {r["sap_code"]: r["name"] for r in hierarchy["regions"]}
    zone_map = {z["sap_code"]: z["name"] for z in hierarchy["zones"]}
    div_map = {d["sap_code"]: d["name"] for d in hierarchy["divisions"]}
    saved_2027 = config.get("budgets_2027", {})

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "2027 Monthly Budgets"

    headers = [
        "SAPAreaCode",
        "AreaCode",
        "Territory",
        "Region",
        "Zone",
        "Division",
        "MIO SAP",
        "MIO Name",
        *MONTHS_2027,
    ]
    ws.append(headers)

    hdr_fill = PatternFill("solid", fgColor="1E3A8A")
    hdr_font = Font(bold=True, color="FFFFFF", size=10)
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = hdr_fill
        cell.font = hdr_font
        cell.alignment = Alignment(horizontal="center", vertical="center")

    for t in hierarchy["territories"]:
        sap = t["sap_code"]
        row_vals = [
            sap,
            t["code"],
            t["name"],
            reg_map.get(t["region_sap"], ""),
            zone_map.get(t["zone_sap"], ""),
            div_map.get(t["division_sap"], ""),
            t["mio_sap"],
            t["mio_name"],
        ]
        for ym in MONTHS_2027:
            val = saved_2027.get(ym, {}).get(sap)
            if val is None and prefill_from_active:
                val = active_budgets.get(sap, 0)
            row_vals.append(round(float(val), 2) if val not in (None, "") else 0)
        ws.append(row_vals)

    ws.freeze_panes = "I2"
    widths = [14, 10, 26, 22, 18, 16, 12, 24] + [13] * 12
    for idx, w in enumerate(widths, start=1):
        col_letter = openpyxl.utils.get_column_letter(idx)
        ws.column_dimensions[col_letter].width = w

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    wb.save(out_path)
    return out_path


def import_budgets_xlsx(xlsx_path: str) -> dict:
    """Import territory monthly budgets for 2027-01..2027-12 into app_config.json."""
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        config = json.load(f)

    wb = openpyxl.load_workbook(xlsx_path, data_only=True, read_only=True)
    ws = wb.active
    rows = ws.iter_rows(values_only=True)
    header = [str(c or "").strip() for c in next(rows)]

    sap_idx = None
    for idx, h in enumerate(header):
        if h.lower().replace(" ", "") in ("sapareacode", "sapcode", "sap"):
            sap_idx = idx
            break
    if sap_idx is None:
        raise ValueError("Missing SAPAreaCode column in Excel workbook.")

    ym_cols = {}
    for idx, h in enumerate(header):
        norm = h.strip()
        if norm in MONTHS_2027:
            ym_cols[norm] = idx

    if not ym_cols:
        raise ValueError("No 2027-01..2027-12 month columns found.")

    budgets = config.setdefault("budgets_2027", {})
    for ym in ym_cols:
        budgets.setdefault(ym, {})

    updated_cells = 0
    for row in rows:
        raw_sap = row[sap_idx] if sap_idx < len(row) else None
        if raw_sap in (None, ""):
            continue
        try:
            sap = str(int(float(raw_sap)))
        except Exception:
            sap = str(raw_sap).strip()
        for ym, col_idx in ym_cols.items():
            val = row[col_idx] if col_idx < len(row) else None
            if val in (None, ""):
                continue
            num = round(float(val), 2)
            if num >= 0:
                budgets[ym][sap] = num
                updated_cells += 1

    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(config, f, indent=2, ensure_ascii=False)

    return {"months": sorted(ym_cols.keys()), "updated_cells": updated_cells}


def main():
    parser = argparse.ArgumentParser(description="Export or import 2027 monthly territory budgets.")
    parser.add_argument("--export", nargs="?", const=DEFAULT_TEMPLATE_PATH, help="Write 2027 Excel template")
    parser.add_argument("--prefill", action="store_true", help="Prefill template from active month ERP budgets")
    parser.add_argument("--import-file", help="Import 2027 Excel workbook into app_config.json")
    args = parser.parse_args()

    if args.import_file:
        res = import_budgets_xlsx(args.import_file)
        print(f"Imported {res['updated_cells']} budget cells across {len(res['months'])} months.")
    else:
        out = export_template(args.export or DEFAULT_TEMPLATE_PATH, prefill_from_active=args.prefill)
        print(f"Exported 2027 budget template -> {out}")


if __name__ == "__main__":
    main()
