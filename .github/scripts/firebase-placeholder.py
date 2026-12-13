"""CI専用の仮設定。実プロジェクトの設定は決して上書きしない。"""
import json
import os
from pathlib import Path
target = Path(__file__).resolve().parents[2] / "android/app/google-services.json"
if os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("This script runs only in GitHub Actions")
if target.exists():
    raise SystemExit("Refusing to overwrite an existing Firebase configuration")
clients = []
for i, package in enumerate(("blog.nextlab.echo", "blog.nextlab.echo.debug")):
    clients.append({
        "client_info": {"mobilesdk_app_id": f"1:000000000000:android:{i:022d}", "android_client_info": {"package_name": package}},
        "oauth_client": [{"client_id": "000000000000-ci.apps.googleusercontent.com", "client_type": 3}],
        "api_key": [{"current_key": "NOT_A_REAL_KEY_0000000000000000000000"}],
        "services": {"appinvite_service": {"other_platform_oauth_client": []}},
    })
with target.open("x", encoding="utf-8") as output:
    json.dump({
    "project_info": {"project_number": "000000000000", "project_id": "rinowa-ci-placeholder", "storage_bucket": "rinowa-ci-placeholder.appspot.com"},
    "client": clients, "configuration_version": "1",
    }, output)
