#!/usr/bin/env python3
"""
apps-script/Code.gs 서버 로직을 Apps Script 모의 객체로 검증하는 스크립트 (QuickJS).

  python3 tests/run_codegs_tests.py
"""
import os
import sys

import quickjs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    return open(os.path.join(ROOT, rel), encoding="utf-8").read()


def main():
    ctx = quickjs.Context()
    lines = []
    ctx.add_callable("__print", lambda s: lines.append(str(s)))
    ctx.eval("var console = { log: function (s) { __print(s); } };")
    ctx.eval(read("tests/codegs_mocks.js"))
    ctx.eval(read("apps-script/Code.gs"))
    error = None
    try:
        ctx.eval(read("tests/codegs.test.js"))
    except Exception as exc:  # noqa: BLE001
        error = str(exc)
    for line in lines:
        print(line)
    if error:
        print("오류:", error)
    if error or "실패 0건" not in "".join(lines):
        sys.exit(1)
    print("\nQuickJS 실행 완료 ✅")


if __name__ == "__main__":
    main()
