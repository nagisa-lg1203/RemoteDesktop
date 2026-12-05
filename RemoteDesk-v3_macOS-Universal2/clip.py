"""Text clipboard bridge for RemoteDesk v3 (host side, macOS pbcopy/pbpaste)."""
import subprocess


def get_text():
    try:
        result = subprocess.run(['pbpaste'], capture_output=True, timeout=2)
        if result.returncode != 0:
            return None
        text = result.stdout.decode('utf-8', errors='replace')
        return text if text else None
    except Exception:
        return None


def set_text(text: str) -> None:
    subprocess.run(['pbcopy'], input=text.encode('utf-8'), timeout=2)
