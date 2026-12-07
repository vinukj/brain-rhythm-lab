"""Run the tests without pytest (the prepsense venv does not ship it)."""
import sys
import traceback
import types
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    import pytest  # noqa: F401
except ImportError:
    shim = types.ModuleType("pytest")

    class _Mark:
        @staticmethod
        def skipif(condition, reason=""):
            def wrap(fn):
                fn._skip = condition
                return fn
            return wrap

    shim.mark = _Mark()
    sys.modules["pytest"] = shim

import test_dsp  # noqa: E402

failed = 0
for name in sorted(n for n in dir(test_dsp) if n.startswith("test_")):
    fn = getattr(test_dsp, name)
    if getattr(fn, "_skip", False):
        print("SKIP", name)
        continue
    try:
        fn()
        print("PASS", name)
    except Exception:
        failed += 1
        print("FAIL", name)
        traceback.print_exc()
sys.exit(1 if failed else 0)
