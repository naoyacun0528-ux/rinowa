"""Pixel で、アプリを起動してから「一覧が出る」までの時間と、つないでいる接続の数を測る（数字だけを残す）。

使い方:  python tools/measure-pixel-start.py blog.nextlab.echo jp.naver.line.android

- 強制終了してから起動し、画面の部品の一覧（uiautomator dump）を繰り返し取って、
  「スクロールできる部品に、子が3つ以上できた」最初の時刻を「一覧が出た」とする。
- 画面の文字・名前・メッセージの中身は、読んでも保存も表示もしない（数えるだけ）。
- 接続の数は、アプリのUIDが持つ ESTABLISHED の数と、相手のアドレスの種類数（アドレスそのものは残さない）。
- 端末は画面ロックを解除しておく。対象以外のアプリには触れない。
"""
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET


def adb(*args, check=False):
    result = subprocess.run(["adb", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return result.stdout


def list_ready() -> bool:
    adb("shell", "uiautomator", "dump", "/sdcard/rinowa-ui.xml")
    xml = adb("shell", "cat", "/sdcard/rinowa-ui.xml")
    start = xml.find("<?xml")
    if start < 0:
        return False
    try:
        root = ET.fromstring(xml[start:])
    except ET.ParseError:
        return False
    return any(node.get("scrollable") == "true" and len(list(node)) >= 3 for node in root.iter("node"))


def connections(uid: str):
    count, remotes = 0, set()
    for path in ("/proc/net/tcp", "/proc/net/tcp6"):
        for line in adb("shell", "cat", path).splitlines()[1:]:
            parts = line.split()
            if len(parts) > 7 and parts[3] == "01" and parts[7] == uid:
                count += 1
                remotes.add(parts[2].split(":")[0])
    return count, len(remotes)


def uid_of(package: str) -> str:
    match = re.search(r"userId=(\d+)", adb("shell", "dumpsys", "package", package))
    return match.group(1) if match else ""


def main(packages):
    for package in packages:
        activity = adb("shell", "cmd", "package", "resolve-activity", "--brief", "-c", "android.intent.category.LAUNCHER", package).strip().splitlines()[-1]
        uid = uid_of(package)
        print(f"== {package}")
        for run in range(1, 5):
            adb("shell", "am", "force-stop", package)
            time.sleep(2)
            started = time.time()
            adb("shell", "am", "start", "-n", activity)
            ready = None
            while time.time() - started < 30:
                if list_ready():
                    ready = time.time() - started
                    break
            time.sleep(4)
            established, hosts = connections(uid)
            label = f"{ready:.2f}秒" if ready is not None else "30秒でも出ない"
            print(f"  run{run}: 一覧が出るまで {label}（確認の間隔を含む） / 起動4秒後の接続 {established}本・相手 {hosts}種類")
            adb("shell", "input", "keyevent", "KEYCODE_HOME")
            time.sleep(1)
        adb("shell", "rm", "-f", "/sdcard/rinowa-ui.xml")


main(sys.argv[1:])
