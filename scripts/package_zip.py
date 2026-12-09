import json
import os
import subprocess
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(ROOT, "dist")
ZIP_PATH = os.path.join(DIST_DIR, "fb-team-uploader-v3.3.3.zip")

EXTENSION_FILES = [
    "manifest.json",
    "selectors.json",
    "selectors.js",
    "rotation_core.js",
    "media_store.js",
    "xls_parser.js",
    "background.js",
    "content.js",
    "sidepanel.html",
    "sidepanel.css",
    "sidepanel.js",
    "README.md",
    os.path.join("icons", "icon16.png"),
    os.path.join("icons", "icon48.png"),
    os.path.join("icons", "icon128.png"),
]


def verify_json_and_manifest():
    with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    assert manifest["manifest_version"] == 3
    assert manifest["version"] == "3.3.3"
    for perm in ["sidePanel", "alarms", "storage", "unlimitedStorage", "notifications", "scripting"]:
        assert perm in manifest["permissions"], f"Missing permission: {perm}"

    with open(os.path.join(ROOT, "selectors.json"), encoding="utf-8") as f:
        sel = json.load(f)
    for key in [
        "fileInput",
        "groupComposerTriggers",
        "buySellComposerTriggers",
        "buySellTypePickerKeywords",
        "buySellItemTypeLabels",
        "buySellNextButtonLabels",
        "marketplaceFieldLabels",
        "anomalyKeywords",
        "pendingApprovalKeywords",
        "commentTextboxExcludeLabels",
        "composerPhotoButtonLabels",
        "groupUnpostableSignals",
    ]:
        assert key in sel, f"Missing selector key: {key}"

    for rel in EXTENSION_FILES:
        full = os.path.join(ROOT, rel)
        assert os.path.exists(full), f"Missing extension file: {rel}"

    print("Manifest, selectors.json, and all required files verified.")


def verify_js_syntax_with_jsc():
    jsc = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc"
    js_files = [f for f in EXTENSION_FILES if f.endswith(".js")]
    use_jsc = os.path.exists(jsc)
    for rel in js_files:
        full = os.path.join(ROOT, rel)
        if use_jsc:
            with open(full, encoding="utf-8") as f:
                code = f.read()
            checker = f"var s = {json.dumps(code)}; new Function(s); print('SYNTAX_OK: {rel}');"
            res = subprocess.run([jsc, "-e", checker], capture_output=True, text=True)
            assert res.returncode == 0, f"Syntax error in {rel}:\n{res.stderr}\n{res.stdout}"
            print(res.stdout.strip())
        else:
            res = subprocess.run(["node", "--check", full], capture_output=True, text=True)
            assert res.returncode == 0, f"Syntax error in {rel}:\n{res.stderr}\n{res.stdout}"
            print(f"SYNTAX_OK: {rel}")


def build_zip():
    os.makedirs(DIST_DIR, exist_ok=True)
    with zipfile.ZipFile(ZIP_PATH, "w", zipfile.ZIP_DEFLATED) as zf:
        for rel in EXTENSION_FILES:
            full = os.path.join(ROOT, rel)
            arcname = os.path.join("fb-team-uploader", rel)
            zf.write(full, arcname)

    with zipfile.ZipFile(ZIP_PATH, "r") as zf:
        names = sorted(zf.namelist())
        assert len(names) == len(EXTENSION_FILES), f"Expected {len(EXTENSION_FILES)} zip entries, got {len(names)}"
        print(f"ZIP ready: {ZIP_PATH} ({len(names)} entries, {os.path.getsize(ZIP_PATH)} bytes)")


if __name__ == "__main__":
    verify_json_and_manifest()
    verify_js_syntax_with_jsc()
    build_zip()
