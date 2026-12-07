"""Putting a finished file in place on Windows, where another program (an antivirus, the search
indexer, a backup or sync tool) can hold the old file for a moment. The rename is tried again for
about two seconds; anything else, or a lock that lasts, is raised as before.
"""

from __future__ import annotations

import os
import sys
import time

# Access denied, sharing violation, lock violation: a file another program has open.
_BUSY = {5, 32, 33}


def replace(src, dst, tries: int = 10, wait: float = 0.04) -> None:
    for attempt in range(tries):
        try:
            os.replace(src, dst)
            return
        except PermissionError as error:
            busy = sys.platform == "win32" and getattr(error, "winerror", None) in _BUSY
            if not busy or attempt == tries - 1:
                raise
            time.sleep(wait * (attempt + 1))
