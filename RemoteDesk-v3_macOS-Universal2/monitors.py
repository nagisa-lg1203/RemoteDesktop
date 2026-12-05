"""Canonical monitor list for RemoteDesk v3 (macOS).

Monitors are indexed by position (left to right) as reported by mss.
Rects are in points in the macOS global display space (origin at the
top-left of the primary display), the same space CGEvent uses, so the
input layer needs no extra conversion.
"""
import mss

_cache = None


def list_monitors():
    global _cache
    if _cache is None:
        with mss.MSS() as sct:
            mons = [dict(m) for m in sct.monitors[1:]]
        mons.sort(key=lambda m: (m['left'], m['top']))
        _cache = [
            {'left': m['left'], 'top': m['top'], 'width': m['width'], 'height': m['height']}
            for m in mons
        ]
    return _cache


def get(index):
    mons = list_monitors()
    if not isinstance(index, int) or not 0 <= index < len(mons):
        index = 0
    return mons[index]
