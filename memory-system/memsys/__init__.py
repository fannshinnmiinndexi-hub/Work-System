"""A long-term memory for one person, kept by AI agents. See docs/DESIGN.md."""

import sys as _sys
from pathlib import Path as _Path

__version__ = "0.6.15"

# Packages kept inside the project (vendor/py), e.g. tiktoken, so nothing is installed system-wide.
_vendor = _Path(__file__).resolve().parent.parent / "vendor" / "py"
if _vendor.is_dir() and str(_vendor) not in _sys.path:
    _sys.path.append(str(_vendor))
