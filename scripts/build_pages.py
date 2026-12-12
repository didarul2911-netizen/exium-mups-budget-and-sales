"""Build static GitHub Pages output inside docs/ cleanly and deterministically."""
import json
import os
import re
import shutil
import sys

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS_DIR = os.path.join(BASE_DIR, "docs")
STATIC_DIR = os.path.join(BASE_DIR, "static")
DATA_DIR = os.path.join(BASE_DIR, "data")
TEMPLATE_PATH = os.path.join(BASE_DIR, "templates", "index.html")
CONFIG_PATH = os.path.join(DATA_DIR, "app_config.json")


def build_pages(default_cloud_url: str = "") -> None:
    if os.path.exists(DOCS_DIR):
        cname = None
        cname_path = os.path.join(DOCS_DIR, "CNAME")
        if os.path.exists(cname_path):
            with open(cname_path, "r", encoding="utf-8") as f:
                cname = f.read()
        shutil.rmtree(DOCS_DIR)
        os.makedirs(DOCS_DIR, exist_ok=True)
        if cname is not None:
            with open(cname_path, "w", encoding="utf-8") as f:
                f.write(cname)
    else:
        os.makedirs(DOCS_DIR, exist_ok=True)

    # 1. Copy static assets (css, js, img, pic)
    docs_static = os.path.join(DOCS_DIR, "static")
    for sub in ("css", "js", "img", "pic"):
        src = os.path.join(STATIC_DIR, sub)
        dst = os.path.join(docs_static, sub)
        if os.path.exists(src):
            shutil.copytree(src, dst)

    # 2. Copy JSON data bundles + 2027 Excel template
    docs_data = os.path.join(DOCS_DIR, "data")
    os.makedirs(docs_data, exist_ok=True)
    for fname in (
        "hierarchy.json",
        "app_config.json",
        "sales_bundle.json",
        "Exium_2027_Monthly_Budgets_Template.xlsx",
    ):
        src = os.path.join(DATA_DIR, fname)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(docs_data, fname))

    # 3. Compile index.html with static flags and relative paths
    with open(TEMPLATE_PATH, "r", encoding="utf-8") as f:
        html = f.read()

    app_title = "Exium MUPS Budget and Sales"
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as cf:
                app_title = json.load(cf).get("app_title") or app_title
        except Exception:
            pass

    html = html.replace("{{ app_title }}", app_title)
    html = re.sub(r'href="/static/', 'href="static/', html)
    html = re.sub(r'src="/static/', 'src="static/', html)
    html = html.replace('href="/manifest.webmanifest"', 'href="manifest.webmanifest"')

    static_flags = (
        f'<script>window.EXIUM_STATIC_MODE = true; '
        f'window.EXIUM_DEFAULT_CLOUD_URL = {json.dumps(default_cloud_url)};</script>'
    )
    html = html.replace("<!-- __EXIUM_RUNTIME_FLAGS__ -->", static_flags)

    with open(os.path.join(DOCS_DIR, "index.html"), "w", encoding="utf-8") as f:
        f.write(html)

    # 4. Write relative PWA manifest and Service Worker
    manifest = {
        "name": app_title,
        "short_name": "Exium MUPS",
        "description": "Exium (EXM + EMP) monthly budget, daily targets, and performance leaderboard",
        "start_url": "./",
        "scope": "./",
        "display": "standalone",
        "background_color": "#f4f6fb",
        "theme_color": "#2563eb",
        "icons": [
            {"src": "static/img/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
            {"src": "static/img/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
        ],
    }
    with open(os.path.join(DOCS_DIR, "manifest.webmanifest"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    sw_src = os.path.join(STATIC_DIR, "js", "sw.js")
    if os.path.exists(sw_src):
        with open(sw_src, "r", encoding="utf-8") as f:
            sw_code = f.read()
        sw_code = sw_code.replace("'/static/", "'static/").replace("'/manifest.webmanifest'", "'manifest.webmanifest'")
        with open(os.path.join(DOCS_DIR, "sw.js"), "w", encoding="utf-8") as f:
            f.write(sw_code)

    # 5. Prevent GitHub Jekyll processing so all paths resolve as-is
    with open(os.path.join(DOCS_DIR, ".nojekyll"), "w", encoding="utf-8") as f:
        f.write("")

    pic_count = len(os.listdir(os.path.join(docs_static, "pic"))) if os.path.exists(os.path.join(docs_static, "pic")) else 0
    print(f"Built docs/ static bundle ({pic_count} portraits, data JSONs, relative PWA manifest & sw.js).")


if __name__ == "__main__":
    cloud_url = os.environ.get("EXIUM_DEFAULT_CLOUD_URL", "")
    build_pages(cloud_url)
