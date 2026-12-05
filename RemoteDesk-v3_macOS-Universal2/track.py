"""WebRTC screen track for RemoteDesk v3 (macOS port: mss capture).

mss returns BGRA frames; channels are reordered to RGB for aiortc.
On Retina displays the grabbed image is in pixels (2x the point size
of the rect); the width cap below scales it back down when encoding.
"""
import asyncio
import threading
import time
from fractions import Fraction
import mss
import numpy as np
from aiortc import VideoStreamTrack
from av import VideoFrame

_local = threading.local()

def _sct():
 if not hasattr(_local, 'sct'): _local.sct = mss.MSS()
 return _local.sct

def _grab(rect):
 shot = _sct().grab(rect)
 arr = np.frombuffer(shot.bgra, dtype=np.uint8).reshape(shot.height, shot.width, 4)
 return arr[:, :, [2, 1, 0]]

class ScreenTrack(VideoStreamTrack):
 def __init__(self, monitor=None, width=None, fps=30):
  super().__init__()
  if monitor is None:
   with mss.MSS() as sct: monitor = sct.monitors[1]
  self.rect = {'left': monitor['left'], 'top': monitor['top'], 'width': monitor['width'], 'height': monitor['height']}
  self.w = width; self.fps = fps; self._pts = 0; self._start = None
 def stop(self): super().stop()
 async def recv(self):
  if self._start is None: self._start = time.time()
  frame = await asyncio.to_thread(_grab, self.rect)
  out = VideoFrame.from_ndarray(frame, format='rgb24')
  if self.w and out.width > self.w:
   h = max(2, round(out.height * self.w / out.width / 2) * 2); out = out.reformat(width=self.w, height=h)
  out.pts = self._pts; out.time_base = Fraction(1, 90000); self._pts += int(90000 / self.fps)
  wait = self._start + self._pts / 90000 - time.time()
  if wait > 0: await asyncio.sleep(wait)
  return out
