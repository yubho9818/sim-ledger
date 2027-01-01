#!/usr/bin/env python3
"""
Node.js가 없는 환경에서 QuickJS(Python 패키지 `quickjs`)로 parser.js 단위 테스트와
JS 파일 문법 검사를 실행하는 보조 스크립트.

  python3 tests/run_tests_quickjs.py          # parser.js 단위 테스트
  python3 tests/run_tests_quickjs.py syntax   # JS 파일 문법 검사(node --check 대용)

Node.js가 있다면 `node tests/parser.test.js` 를 그대로 실행하면 됩니다.
"""
import json
import os
import sys

import quickjs

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def make_context():
    ctx = quickjs.Context()
    lines = []
    ctx.add_callable("__print", lambda s: lines.append(str(s)))
    ctx.eval("var console = { log: function (s) { __print(s); } };")
    return ctx, lines


def syntax_check(path):
    """파일을 실행하지 않고 컴파일만 해서 문법 오류를 잡는다. (node --check 대용)"""
    src = open(path, encoding="utf-8").read()
    ctx, _ = make_context()
    try:
        # new Function(src) 는 본문을 컴파일만 하고 실행하지 않는다.
        ctx.eval("var __src = " + json.dumps(src) + ";")
        ctx.eval("new Function(__src);")
    except Exception as exc:  # noqa: BLE001
        return False, str(exc)
    return True, ""


def run_parser_tests():
    ctx, lines = make_context()
    parser_src = open(os.path.join(ROOT, "parser.js"), encoding="utf-8").read()
    test_src = open(os.path.join(ROOT, "tests", "parser.test.js"), encoding="utf-8").read()
    ctx.eval(parser_src)
    error = None
    try:
        ctx.eval(test_src)
    except Exception as exc:  # noqa: BLE001
        error = str(exc)
    return lines, error


def run_app_tests():
    ctx, lines = make_context()
    parser_src = open(os.path.join(ROOT, "parser.js"), encoding="utf-8").read()
    app_src = open(os.path.join(ROOT, "app.js"), encoding="utf-8").read()
    test_src = open(os.path.join(ROOT, "tests", "app_logic.test.js"), encoding="utf-8").read()
    ctx.eval("var window = globalThis;")
    ctx.eval(parser_src)
    error = None
    try:
        ctx.eval(app_src)
        ctx.eval(test_src)
    except Exception as exc:  # noqa: BLE001
        error = str(exc)
    return lines, error


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "test"

    if mode == "syntax":
        targets = [
            "parser.js",
            "app.js",
            "sw.js",
            "apps-script/Code.gs",
            "tests/parser.test.js",
            "tests/app_logic.test.js",
        ]
        ok = True
        for rel in targets:
            path = os.path.join(ROOT, rel)
            if not os.path.exists(path):
                print(f"[건너뜀] {rel} (없음)")
                continue
            valid, err = syntax_check(path)
            if valid:
                print(f"[문법 OK] {rel}")
            else:
                ok = False
                print(f"[문법 오류] {rel}: {err}")
        sys.exit(0 if ok else 1)

    if mode == "app":
        lines, error = run_app_tests()
        for line in lines:
            print(line)
        if error:
            print("오류:", error)
        if error or "실패 0건" not in "".join(lines):
            sys.exit(1)
        print("\nQuickJS 실행 완료 ✅")
        return

    lines, error = run_parser_tests()
    for line in lines:
        print(line)
    if error:
        print("오류:", error)
    if error or "실패 0건" not in "".join(lines):
        sys.exit(1)
    print("\nQuickJS 실행 완료 ✅")


if __name__ == "__main__":
    main()
