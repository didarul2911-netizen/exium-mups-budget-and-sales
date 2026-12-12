"""Build master FF hierarchy JSON (with SHA-256 PIN hashes), PWA icons, and compressed SAP portraits from g:\\PIC."""
import hashlib
import json
import os
import re
import time
import openpyxl
from PIL import Image, ImageOps

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FF_LIST_PATH = os.environ.get(
    "EXIUM_FF_LIST_PATH",
    r"G:\Exium\Rx Generation App\data\Updated FF List.xlsx",
)
MM_PATH = os.environ.get(
    "EXIUM_MARKET_MAPPING_PATH",
    r"G:\Exium\Rx Generation App\Market Mapping\Market Mapping.xlsx",
)
PIC_SRC_DIR = os.environ.get("EXIUM_PIC_DIR", r"g:\PIC")
FALLBACK_PIC_DIR = r"G:\Exium\Exium FF Everything\PIC"

DATA_DIR = os.path.join(BASE_DIR, "data")
PIC_OUT_DIR = os.path.join(BASE_DIR, "static", "pic")
IMG_DIR = os.path.join(BASE_DIR, "static", "img")


def clean_str(val) -> str:
    if val is None:
        return ""
    s = str(val).strip()
    if s.upper() == "NULL":
        return ""
    if s.endswith(".0") and s[:-2].isdigit():
        s = s[:-2]
    return s


def clean_phone(val) -> tuple[str, str]:
    s = clean_str(val).lstrip("'")
    digits = re.sub(r"\D", "", s)
    if len(digits) >= 4:
        return digits, digits[-4:]
    return digits, "1234"


def mask_hint(phone: str) -> str:
    if not phone or len(phone) < 4:
        return "Default PIN: 1234"
    return f"Mobile: ****{phone[-4:]}"


def sha256_pin(role: str, target_sap: str, pin: str) -> str:
    raw = f"EXIUM_SALES:{role}:{target_sap}:{pin}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def generate_pwa_icons():
    logo_path = os.path.join(IMG_DIR, "exium-logo.png")
    if not os.path.exists(logo_path):
        return
    logo = Image.open(logo_path).convert("RGBA")
    for size in (192, 512):
        canvas = Image.new("RGBA", (size, size), (255, 255, 255, 255))
        pad = int(size * 0.14)
        img = logo.copy()
        img.thumbnail((size - 2 * pad, size - 2 * pad), Image.Resampling.LANCZOS)
        offset = ((size - img.width) // 2, (size - img.height) // 2)
        canvas.paste(img, offset, img)
        canvas.convert("RGB").save(os.path.join(IMG_DIR, f"icon-{size}.png"), format="PNG", optimize=True)
    print("Generated PWA icons (192x192, 512x512).", flush=True)


def build_pic_source_index() -> dict[str, str]:
    index: dict[str, str] = {}
    for folder in (PIC_SRC_DIR, FALLBACK_PIC_DIR):
        if not os.path.isdir(folder):
            continue
        files = [
            f for f in os.listdir(folder)
            if os.path.splitext(f)[1].lower() in (".jpg", ".jpeg", ".png", ".webp")
        ]
        # Prefer primary folder & newer / "new"-tagged files
        files.sort(
            key=lambda p: (
                1 if "new" in p.lower() else 0,
                os.path.getmtime(os.path.join(folder, p)),
            ),
            reverse=True,
        )
        for fname in files:
            m = re.match(r"^(\d+)", fname)
            code = m.group(1) if m else fname.split(".")[0].split("_")[0].strip()
            if code and code not in index:
                index[code] = os.path.join(folder, fname)
    return index


def compress_portrait(src_path: str, dst_path: str) -> bool:
    try:
        with Image.open(src_path) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            w, h = im.size
            side = min(w, h)
            # Top-weighted square crop so faces stay centered
            left = (w - side) // 2
            top = max(0, int((h - side) * 0.22)) if h > w else 0
            im = im.crop((left, top, left + side, top + side))
            im = im.resize((96, 96), Image.Resampling.LANCZOS)
            im.save(dst_path, format="JPEG", quality=76, optimize=True)
        return True
    except Exception:
        return False


def load_market_mapping_counts() -> dict[str, dict]:
    """Count total & Exium (EMP/EXM) mapped doctors per SAPAreaCode from Market Mapping.xlsx."""
    if not os.path.exists(MM_PATH):
        print(f"[!] Market Mapping not found at {MM_PATH}, skipping doctor counts.", flush=True)
        return {}
    wb = openpyxl.load_workbook(MM_PATH, read_only=True, data_only=True)
    ws = wb["MM_Team-A"] if "MM_Team-A" in wb.sheetnames else wb.active

    counts: dict[str, dict] = {}
    seen_docs: set[tuple[str, str]] = set()
    hdr: dict[str, int] = {}

    for idx, r in enumerate(ws.iter_rows(values_only=True), start=1):
        if idx < 3:
            continue
        if idx == 3:
            hdr = {clean_str(col): i for i, col in enumerate(r) if col is not None}
            continue
        sap = clean_str(r[hdr["SAPAreaCode"]])
        dr_id = clean_str(r[hdr["DrChildID"]])
        if not sap or not dr_id:
            continue
        key = (sap, dr_id)
        if key in seen_docs:
            continue
        seen_docs.add(key)

        emp_cat = clean_str(r[hdr.get("EMP", -1)]).upper() if "EMP" in hdr else ""
        exm_cat = clean_str(r[hdr.get("EXM", -1)]).upper() if "EXM" in hdr else ""
        cats = [c for c in (emp_cat, exm_cat) if c]

        c = counts.setdefault(sap, {"doc_total": 0, "doc_exium": 0, "doc_core": 0, "doc_support": 0, "doc_prospect": 0})
        c["doc_total"] += 1
        if cats:
            c["doc_exium"] += 1
            if any(x.endswith("1") for x in cats):
                c["doc_core"] += 1
            elif any(x.endswith("2") for x in cats):
                c["doc_support"] += 1
            elif any(x.endswith("3") for x in cats):
                c["doc_prospect"] += 1
            else:
                c["doc_support"] += 1

    wb.close()
    print(f"Indexed Market Mapping across {len(counts)} territories ({len(seen_docs):,} doctors).", flush=True)
    return counts


def main():
    t0 = time.time()
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(PIC_OUT_DIR, exist_ok=True)
    generate_pwa_icons()

    pic_src_index = build_pic_source_index()
    print(f"Indexed {len(pic_src_index)} unique SAP photo sources.", flush=True)

    wb = openpyxl.load_workbook(FF_LIST_PATH, read_only=True, data_only=True)
    ws = wb["FF, 202611"] if "FF, 202611" in wb.sheetnames else wb.active

    divisions = {}
    zones = {}
    regions = {}
    territories = {}
    needed_saps = set()

    for r in ws.iter_rows(min_row=2, values_only=True):
        mio_code = clean_str(r[0])
        mio_sap = clean_str(r[1])
        mio_name = clean_str(r[2])
        mio_desig = clean_str(r[3]) or "MIO"
        mio_email = clean_str(r[4])
        mio_phone, mio_pin = clean_phone(r[5])
        area_group = clean_str(r[6]) or "A"
        area_name = clean_str(r[7])
        area_code = clean_str(r[8])
        sap_area_code = clean_str(r[9])

        rm_sap = clean_str(r[11])
        rm_name = clean_str(r[12])
        rm_desig = clean_str(r[13]) or "Regional Head"
        rm_phone, rm_pin = clean_phone(r[15])
        reg_name = clean_str(r[16])
        reg_code = clean_str(r[17])
        sap_reg_code = clean_str(r[18])

        zm_sap = clean_str(r[20])
        zm_name = clean_str(r[21])
        zm_desig = clean_str(r[22]) or "Zonal Head"
        zm_phone, zm_pin = clean_phone(r[24])
        zone_name = clean_str(r[25])
        zone_code = clean_str(r[26])
        sap_zone_code = clean_str(r[27])

        sm_sap = clean_str(r[29])
        sm_name = clean_str(r[30])
        sm_desig = clean_str(r[31]) or "Divisional Head"
        sm_phone, sm_pin = clean_phone(r[33])
        raw_div_name = clean_str(r[34])
        div_name = raw_div_name.replace(" (GEN-A)", "").strip()
        div_code = clean_str(r[35])
        sap_div_code = clean_str(r[36])

        if not sap_area_code:
            continue

        for sc in (mio_sap, rm_sap, zm_sap, sm_sap):
            if sc and sc != "0":
                needed_saps.add(sc)

        if sap_div_code and sap_div_code not in divisions:
            divisions[sap_div_code] = {
                "sap_code": sap_div_code,
                "code": div_code,
                "name": div_name,
                "head_sap": sm_sap,
                "head_name": sm_name,
                "head_desig": sm_desig,
                "phone_hint": mask_hint(sm_phone),
                "pin_hash": sha256_pin("DH", sap_div_code, sm_pin),
            }

        if sap_zone_code and sap_zone_code not in zones:
            zones[sap_zone_code] = {
                "sap_code": sap_zone_code,
                "code": zone_code,
                "name": zone_name,
                "division_sap": sap_div_code,
                "head_sap": zm_sap,
                "head_name": zm_name,
                "head_desig": zm_desig,
                "phone_hint": mask_hint(zm_phone),
                "pin_hash": sha256_pin("ZH", sap_zone_code, zm_pin),
            }

        if sap_reg_code and sap_reg_code not in regions:
            regions[sap_reg_code] = {
                "sap_code": sap_reg_code,
                "code": reg_code,
                "name": reg_name,
                "zone_sap": sap_zone_code,
                "division_sap": sap_div_code,
                "head_sap": rm_sap,
                "head_name": rm_name,
                "head_desig": rm_desig,
                "phone_hint": mask_hint(rm_phone),
                "pin_hash": sha256_pin("RH", sap_reg_code, rm_pin),
            }

        territories[sap_area_code] = {
            "sap_code": sap_area_code,
            "code": area_code,
            "name": area_name,
            "area_group": area_group,
            "region_sap": sap_reg_code,
            "zone_sap": sap_zone_code,
            "division_sap": sap_div_code,
            "mio_code": mio_code,
            "mio_sap": mio_sap,
            "mio_name": mio_name,
            "mio_desig": mio_desig,
            "mio_email": mio_email,
            "phone_hint": mask_hint(mio_phone),
            "pin_hash": sha256_pin("MIO", sap_area_code, mio_pin),
        }

    wb.close()

    # Compress all matched active employee portraits (96x96 JPEG)
    available_pics = set()
    created = 0
    total_bytes = 0
    for sc in sorted(needed_saps):
        dst = os.path.join(PIC_OUT_DIR, f"{sc}.jpg")
        src = pic_src_index.get(sc)
        if src:
            if not os.path.exists(dst):
                if compress_portrait(src, dst):
                    created += 1
            if os.path.exists(dst):
                available_pics.add(sc)
                total_bytes += os.path.getsize(dst)

    # Load Market Mapping doctor counts per territory
    mm_counts = load_market_mapping_counts()

    # Mark has_pic + doctor counts on all entities
    for d in divisions.values():
        d["has_pic"] = d["head_sap"] in available_pics
    for z in zones.values():
        z["has_pic"] = z["head_sap"] in available_pics
    for reg in regions.values():
        reg["has_pic"] = reg["head_sap"] in available_pics
    for t in territories.values():
        t["has_pic"] = t["mio_sap"] in available_pics
        dc = mm_counts.get(t["sap_code"], {})
        t["doc_total"] = dc.get("doc_total", 0)
        t["doc_exium"] = dc.get("doc_exium", 0)
        t["doc_core"] = dc.get("doc_core", 0)
        t["doc_support"] = dc.get("doc_support", 0)
        t["doc_prospect"] = dc.get("doc_prospect", 0)

    admin_pw = os.environ.get("EXIUM_ADMIN_PASSWORD", "Exium MUPS")
    hierarchy = {
        "admin_hash": sha256_pin("ADMIN", "NATIONAL", admin_pw),
        "divisions": sorted(divisions.values(), key=lambda x: x["name"]),
        "zones": sorted(zones.values(), key=lambda x: x["name"]),
        "regions": sorted(regions.values(), key=lambda x: x["name"]),
        "territories": sorted(territories.values(), key=lambda x: x["name"]),
        "counts": {
            "divisions": len(divisions),
            "zones": len(zones),
            "regions": len(regions),
            "territories": len(territories),
            "portraits": len(available_pics),
        },
    }

    out_json = os.path.join(DATA_DIR, "hierarchy.json")
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(hierarchy, f, separators=(",", ":"), ensure_ascii=False)

    print(
        f"Done in {time.time() - t0:.1f}s: "
        f"{len(divisions)} Divisions, {len(zones)} Zones, {len(regions)} Regions, {len(territories)} Territories | "
        f"Portraits ready: {len(available_pics)} ({created} newly compressed, {total_bytes / (1024*1024):.2f} MB total).",
        flush=True,
    )


if __name__ == "__main__":
    main()
