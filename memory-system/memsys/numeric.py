"""One import path for NumPy, including when two pipe workers first need it at once.

Do not import this in lightweight views. Python's module lock serializes the native
initialization here before search, embedding or fitting can use it on Windows.
"""

try:
    import numpy as np
except ImportError:
    np = None  # keyword search needs only the standard library
