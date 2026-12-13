"""仮設定スクリプトは一時プロジェクトだけで検査する。実設定には触れない。"""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

with tempfile.TemporaryDirectory(prefix="rinowa-placeholder-") as root:
    project = Path(root)
    scripts = project / ".github/scripts"
    scripts.mkdir(parents=True)
    source = Path(__file__).with_name("firebase-placeholder.py")
    script = scripts / source.name
    shutil.copyfile(source, script)
    target = project / "android/app/google-services.json"
    target.parent.mkdir(parents=True)
    env = dict(os.environ)
    env.pop("GITHUB_ACTIONS", None)
    assert subprocess.run([sys.executable, str(script)], env=env, capture_output=True).returncode != 0
    assert not target.exists()
    env["GITHUB_ACTIONS"] = "true"
    assert subprocess.run([sys.executable, str(script)], env=env, capture_output=True).returncode == 0
    target.write_text("synthetic-existing-config", encoding="utf-8")
    assert subprocess.run([sys.executable, str(script)], env=env, capture_output=True).returncode != 0
    assert target.read_text(encoding="utf-8") == "synthetic-existing-config"
print("PASS: CI-only creation and existing configuration preservation")
