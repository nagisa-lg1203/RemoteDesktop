"""CGEvent input execution for RemoteDesk v3 (macOS port).

Control messages arrive as parsed JSON dicts. Mouse coordinates are
normalized 0..1 within the target monitor rect; keys are named by
KeyboardEvent.code and translated to macOS virtual keycodes.

Posting events to the HID tap requires the Accessibility permission;
capturing the screen requires the Screen Recording permission. Without
them macOS silently drops the events.
"""

from Quartz import (
    CGDisplayBounds,
    CGEventCreateKeyboardEvent,
    CGEventCreateMouseEvent,
    CGEventCreateScrollWheelEvent,
    CGEventPost,
    CGMainDisplayID,
    kCGEventLeftMouseDown,
    kCGEventLeftMouseDragged,
    kCGEventLeftMouseUp,
    kCGEventMouseMoved,
    kCGEventOtherMouseDown,
    kCGEventOtherMouseDragged,
    kCGEventOtherMouseUp,
    kCGEventRightMouseDown,
    kCGEventRightMouseDragged,
    kCGEventRightMouseUp,
    kCGHIDEventTap,
    kCGMouseButtonCenter,
    kCGMouseButtonLeft,
    kCGMouseButtonRight,
    kCGScrollEventUnitPixel,
)


# (button, down event, up event, dragged event) per mouse button name.
BUTTON_EVENTS = {
    "left": (kCGMouseButtonLeft, kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGEventLeftMouseDragged),
    "middle": (kCGMouseButtonCenter, kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGEventOtherMouseDragged),
    "right": (kCGMouseButtonRight, kCGEventRightMouseDown, kCGEventRightMouseUp, kCGEventRightMouseDragged),
}

# KeyboardEvent.code -> macOS virtual keycode (kVK_*), US layout positions.
KEYCODE_BY_CODE = {
    "Backspace": 51,
    "Tab": 48,
    "Enter": 36,
    "ShiftLeft": 56,
    "ShiftRight": 60,
    "ControlLeft": 59,
    "ControlRight": 62,
    "AltLeft": 58,
    "AltRight": 61,
    "CapsLock": 57,
    "Escape": 53,
    "Space": 49,
    "PageUp": 116,
    "PageDown": 121,
    "End": 119,
    "Home": 115,
    "ArrowLeft": 123,
    "ArrowUp": 126,
    "ArrowRight": 124,
    "ArrowDown": 125,
    "PrintScreen": 105,
    "Insert": 114,
    "Delete": 117,
    "MetaLeft": 55,
    "MetaRight": 54,
    "NumLock": 71,
    "ScrollLock": 107,
    "Pause": 113,
    "Semicolon": 41,
    "Equal": 24,
    "Comma": 43,
    "Minus": 27,
    "Period": 47,
    "Slash": 44,
    "Backquote": 50,
    "BracketLeft": 33,
    "Backslash": 42,
    "BracketRight": 30,
    "Quote": 39,
    "NumpadMultiply": 67,
    "NumpadAdd": 69,
    "NumpadSubtract": 78,
    "NumpadDecimal": 65,
    "NumpadDivide": 75,
    "NumpadEnter": 76,
    "NumpadEqual": 81,
    "Digit1": 18,
    "Digit2": 19,
    "Digit3": 20,
    "Digit4": 21,
    "Digit5": 23,
    "Digit6": 22,
    "Digit7": 26,
    "Digit8": 28,
    "Digit9": 25,
    "Digit0": 29,
    "KeyA": 0,
    "KeyB": 11,
    "KeyC": 8,
    "KeyD": 2,
    "KeyE": 14,
    "KeyF": 3,
    "KeyG": 5,
    "KeyH": 4,
    "KeyI": 34,
    "KeyJ": 38,
    "KeyK": 40,
    "KeyL": 37,
    "KeyM": 46,
    "KeyN": 45,
    "KeyO": 31,
    "KeyP": 35,
    "KeyQ": 12,
    "KeyR": 15,
    "KeyS": 1,
    "KeyT": 17,
    "KeyU": 32,
    "KeyV": 9,
    "KeyW": 13,
    "KeyX": 7,
    "KeyY": 16,
    "KeyZ": 6,
    "F1": 122,
    "F2": 120,
    "F3": 99,
    "F4": 118,
    "F5": 96,
    "F6": 97,
    "F7": 98,
    "F8": 100,
    "F9": 101,
    "F10": 109,
    "F11": 103,
    "F12": 111,
    "F13": 105,
    "F14": 107,
    "F15": 113,
    "F16": 106,
    "F17": 64,
    "F18": 79,
    "F19": 80,
    "F20": 90,
}
for number in range(10):
    KEYCODE_BY_CODE[f"Numpad{number}"] = (82, 83, 84, 85, 86, 87, 88, 89, 91, 92)[number]


_pressed_keys = set()
_pressed_buttons = set()
_last_position = (0.0, 0.0)
_target = None


def _primary_rect():
    bounds = CGDisplayBounds(CGMainDisplayID())
    return (bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height)


def _to_absolute(x: float, y: float):
    """Normalized 0..1 -> global display coordinates (points)."""
    left, top, width, height = _target if _target is not None else _primary_rect()
    return (left + x * width, top + y * height)


def _post_mouse(event_type, x: float, y: float, button=kCGMouseButtonLeft) -> None:
    px, py = _to_absolute(x, y)
    event = CGEventCreateMouseEvent(None, event_type, (px, py), button)
    if event is not None:
        CGEventPost(kCGHIDEventTap, event)


def send_move(x: float, y: float) -> None:
    for name in ("left", "right", "middle"):
        if name in _pressed_buttons:
            button, _, _, dragged = BUTTON_EVENTS[name]
            _post_mouse(dragged, x, y, button)
            return
    _post_mouse(kCGEventMouseMoved, x, y)


def send_button(button_name: str, is_down: bool, x: float, y: float) -> None:
    events = BUTTON_EVENTS.get(button_name)
    if events is None:
        return
    button, down, up, _ = events
    _post_mouse(down if is_down else up, x, y, button)


def send_wheel(delta_y: float) -> None:
    # Browser wheel deltas are positive when scrolling down; macOS is inverse.
    pixels = max(-1200, min(1200, round(-delta_y)))
    if not pixels:
        return
    event = CGEventCreateScrollWheelEvent(None, kCGScrollEventUnitPixel, 1, pixels)
    if event is not None:
        CGEventPost(kCGHIDEventTap, event)


def send_key(keycode: int, is_key_up: bool) -> None:
    event = CGEventCreateKeyboardEvent(None, keycode, not is_key_up)
    if event is not None:
        CGEventPost(kCGHIDEventTap, event)


def release_all() -> None:
    """Release every key and mouse button currently held down."""
    for code in list(_pressed_keys):
        keycode = KEYCODE_BY_CODE.get(code)
        if keycode is not None:
            send_key(keycode, True)
    _pressed_keys.clear()
    x, y = _last_position
    for button_name in list(_pressed_buttons):
        send_button(button_name, False, x, y)
    _pressed_buttons.clear()


def set_target(rect) -> None:
    """Aim mouse coordinates at one monitor rect (left, top, width, height).

    Pass None to return to the primary monitor only.
    """
    global _target
    release_all()
    _target = rect


def _normalized_position(message: dict) -> tuple:
    x, y = message.get("x"), message.get("y")
    if (
        not isinstance(x, (int, float))
        or isinstance(x, bool)
        or not isinstance(y, (int, float))
        or isinstance(y, bool)
    ):
        return None, None
    return max(0.0, min(1.0, float(x))), max(0.0, min(1.0, float(y)))


def handle_message(message: dict) -> None:
    """Execute one input control message. Unknown types are ignored."""
    global _last_position
    if not isinstance(message, dict):
        return

    message_type = message.get("type")
    if message_type in {"mouse_move", "mouse_down", "mouse_up"}:
        x, y = _normalized_position(message)
        if x is None or y is None:
            return
        _last_position = (x, y)
        if message_type == "mouse_move":
            send_move(x, y)
            return
        button_name = message.get("button")
        if button_name in BUTTON_EVENTS:
            if message_type == "mouse_down":
                _pressed_buttons.add(button_name)
            else:
                _pressed_buttons.discard(button_name)
            send_button(button_name, message_type == "mouse_down", x, y)
        return

    if message_type == "wheel":
        delta = message.get("deltaY")
        if isinstance(delta, (int, float)) and not isinstance(delta, bool):
            send_wheel(float(delta))
        return

    if message_type in {"key_down", "key_up"}:
        code = message.get("code")
        keycode = KEYCODE_BY_CODE.get(code) if isinstance(code, str) else None
        if keycode is not None:
            if message_type == "key_down":
                _pressed_keys.add(code)
            else:
                _pressed_keys.discard(code)
            send_key(keycode, message_type == "key_up")
