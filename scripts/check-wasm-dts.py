#!/usr/bin/env python3
"""Check services/web/src/client/wasm.d.ts against crates/web's wasm-bindgen exports (ov-1997).

The page calls the wasm module through wasm.d.ts, which is written by hand; the exports are the
`#[wasm_bindgen]` functions and methods in crates/web/src (js.rs and workflow.rs). This fails, naming
each difference, when the two sides disagree on:

- which functions, classes, methods and getters there are (wasm-bindgen's own `free()` and the
  default `init` excepted);
- how many parameters each takes, and which may be left out (Rust's `Option`);
- each parameter's kind where both sides say one: string, boolean, number, bytes, function, array;
- whether it answers a promise (an `async fn`, or one returning `Promise`), and the kind it answers.

It reads the Rust as text, not through rustc: it knows the shapes crates/web writes, and fails on an
export it can't read rather than passing it. scripts/gen-wire-types.sh runs it, so CI's --check does.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUST = sorted((ROOT / "crates/web/src").glob("*.rs"))
DTS = ROOT / "services/web/src/client/wasm.d.ts"

# What wasm-bindgen adds to every class and module on its own.
GLUE = {("", "default"), ("", "init")}
GLUE_METHODS = {"free"}


def strip_rust_comments(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return "\n".join(line.split("//")[0] if not line.lstrip().startswith("#") else line for line in text.splitlines())


def balanced(text, start, open_ch, close_ch):
    """The index just past the bracket that closes the one at `start`."""
    depth = 0
    for i in range(start, len(text)):
        c = text[i]
        if c == open_ch:
            depth += 1
        elif c == close_ch:
            depth -= 1
            if depth == 0:
                return i + 1
    raise ValueError("unbalanced")


def split_top(text, sep=","):
    # `=>` closes no bracket.
    text = text.replace("=>", "\u2192")
    out, depth, cur = [], 0, ""
    for c in text:
        if c in "(<[{":
            depth += 1
        elif c in ")>]}":
            depth -= 1
        if c == sep and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += c
    if cur.strip():
        out.append(cur)
    return [p.strip().replace("\u2192", "=>") for p in out if p.strip()]


def rust_kind(ty):
    """A Rust type's kind as the page sees it, and whether it may be left out."""
    ty = ty.strip().replace(" ", "")
    optional = False
    m = re.fullmatch(r"Option<(.*)>", ty)
    if m:
        optional, ty = True, m.group(1)
    ty = re.sub(r"^&('a)?", "", ty)
    if ty in ("str", "String"):
        return "string", optional
    if ty == "bool":
        return "boolean", optional
    if ty in ("f64", "f32", "u8", "u16", "u32", "u64", "usize", "i8", "i16", "i32", "i64", "isize"):
        return "number", optional
    if ty in ("[u8]", "Vec<u8>", "Uint8Array", "js_sys::Uint8Array"):
        return "bytes", optional
    if ty in ("Function", "js_sys::Function"):
        return "function", optional
    if ty.startswith("Vec<") or ty in ("Array", "js_sys::Array"):
        return "array", optional
    if ty in ("()",):
        return "void", optional
    if ty in ("Promise", "js_sys::Promise"):
        return "promise", optional
    return "any", optional


def rust_return(ret, is_async):
    ret = (ret or "()").strip().replace(" ", "")
    m = re.fullmatch(r"Result<(.*),JsValue>", ret)
    if m:
        ret = m.group(1)
    kind, optional = rust_kind(ret)
    if is_async:
        return "promise", kind
    if kind == "promise":
        return "promise", "any"
    return kind, None


ATTR = re.compile(r"#\[(?:cfg_attr\(target_arch\s*=\s*\"wasm32\",\s*)?(?:wasm_bindgen::prelude::)?wasm_bindgen(\((?:[^()]|\([^()]*\))*\))?\)?\]")


def rust_exports():
    """{(class, name): (params, returns)} for every export; class "" is the module's."""
    out, problems = {}, []
    for path in RUST:
        text = strip_rust_comments(path.read_text())
        # Exported impl blocks: every `pub fn` in them is a method of the class.
        impls = []
        for m in re.finditer(r"#\[wasm_bindgen\]\s*impl\s+(\w+)\s*\{", text):
            end = balanced(text, m.end() - 1, "{", "}")
            impls.append((m.end(), end, m.group(1)))
        for m in re.finditer(r"\bpub\s+(async\s+)?fn\s+(\w+)\s*(<[^>]*>)?\s*\(", text):
            at = m.start()
            cls = next((c for s, e, c in impls if s <= at < e), None)
            # The attributes right above it.
            head = text[:at].rstrip()
            attrs = []
            while True:
                last = head.rfind("\n")
                line = head[last + 1:].strip()
                if line.startswith("#["):
                    attrs.append(line)
                    head = head[:last].rstrip() if last >= 0 else ""
                else:
                    break
            exported = [a for a in attrs if ATTR.fullmatch(a)]
            if cls is None and not exported:
                continue
            if any(re.search(r"\bskip\b", a) for a in exported):
                continue
            name = m.group(2)
            getter = False
            for a in exported:
                js = re.search(r"js_name\s*=\s*(\w+)", a)
                if js:
                    name = js.group(1)
                if re.search(r"\bgetter\b", a):
                    getter = True
            close = balanced(text, m.end() - 1, "(", ")")
            params = split_top(text[m.end():close - 1])
            rest = text[close:text.index("{", close)]
            ret = re.search(r"->\s*(.*)", rest, flags=re.S)
            params = [p for p in params if not re.fullmatch(r"&?(mut\s+)?self", p)]
            kinds = []
            for p in params:
                if ":" not in p:
                    problems.append(f"{path.name}: can't read parameter {p!r} of {name}")
                    continue
                kinds.append(rust_kind(p.split(":", 1)[1]))
            returns = rust_return(ret.group(1) if ret else None, bool(m.group(1)))
            key = (cls or "", name)
            if key in out:
                problems.append(f"{path.name}: {name} is exported twice")
            out[key] = ("getter" if getter else "fn", kinds, returns)
    return out, problems


def strip_ts_comments(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return "\n".join(re.sub(r"//.*", "", line) for line in text.splitlines())


def ts_kind(ty, aliases):
    ty = " ".join(ty.split())
    parts = [p.strip() for p in split_top(ty, "|")]
    optional = any(p in ("null", "undefined") for p in parts)
    parts = [p for p in parts if p not in ("null", "undefined")]
    if len(parts) == 1 and parts[0].startswith("(") and parts[0].endswith(")") and "=>" not in parts[0][1:-1].split("(")[0]:
        inner = parts[0][1:-1].strip()
        if "=>" in inner:
            return "function", optional
        return ts_kind(inner, aliases)[0], optional
    if not parts:
        return "any", optional
    kinds = set()
    for p in parts:
        p = aliases.get(p, p)
        if p == "string" or re.fullmatch(r"'[^']*'", p):
            kinds.add("string")
        elif p == "boolean":
            kinds.add("boolean")
        elif p == "number":
            kinds.add("number")
        elif p == "Uint8Array":
            kinds.add("bytes")
        elif p == "void":
            kinds.add("void")
        elif "=>" in p:
            kinds.add("function")
        elif p.endswith("[]"):
            kinds.add("array")
        elif p.startswith("Promise<"):
            kinds.add("promise")
        else:
            kinds.add("any")
    return (kinds.pop() if len(kinds) == 1 else "any"), optional


def ts_signature(params_text, ret_text, aliases):
    kinds = []
    for p in split_top(params_text):
        name, _, ty = p.partition(":")
        kind, optional = ts_kind(ty, aliases)
        kinds.append((kind, optional or name.strip().endswith("?")))
    ret = " ".join(ret_text.split())
    m = re.fullmatch(r"Promise<(.*)>", ret)
    if m:
        return kinds, ("promise", ts_kind(m.group(1), aliases)[0])
    return kinds, (ts_kind(ret, aliases)[0], None)


def dts_exports():
    text = strip_ts_comments(DTS.read_text())
    start = text.index("declare module 'fc-web'")
    body_start = text.index("{", start)
    body = text[body_start + 1:balanced(text, body_start, "{", "}") - 1]
    aliases = {m.group(1): m.group(2).strip() for m in re.finditer(r"\btype\s+(\w+)\s*=\s*([^\n]+)", body)}
    aliases = {k: v.split("|")[0].strip() for k, v in aliases.items()}
    out, problems = {}, []

    def signature(segment, at):
        open_at = segment.index("(", at)
        close = balanced(segment, open_at, "(", ")")
        colon = segment.index(":", close)
        # The return type runs to the end of its line.
        end = segment.find("\n", colon)
        return segment[open_at + 1:close - 1], segment[colon + 1:end if end >= 0 else None].strip()

    # Classes first, cut out of the body so their methods aren't read as functions.
    rest = body
    for m in list(re.finditer(r"export\s+(?:default\s+)?class\s+(\w+)\s*\{", body)):
        cls = m.group(1)
        end = balanced(body, m.end() - 1, "{", "}")
        inner = body[m.end():end - 1]
        rest = rest.replace(body[m.start():end], "")
        for line_m in re.finditer(r"^\s*(readonly\s+)?(\w+)\s*(\(|:)", inner, flags=re.M):
            name = line_m.group(2)
            if line_m.group(3) == ":":
                ty = inner[line_m.end():inner.find("\n", line_m.end())]
                kind, _ = ts_kind(ty, aliases)
                entry = ("getter", [], (kind, None))
            else:
                params, ret = signature(inner, line_m.start())
                kinds, returns = ts_signature(params, ret, aliases)
                entry = ("fn", kinds, returns)
            if (cls, name) in out:
                problems.append(f"wasm.d.ts: {cls}.{name} is declared twice")
            out[(cls, name)] = entry
    for m in re.finditer(r"export\s+(default\s+)?function\s+(\w+)\s*\(", rest):
        name = "default" if m.group(1) else m.group(2)
        params, ret = signature(rest, m.start())
        kinds, returns = ts_signature(params, ret, aliases)
        if ("", name) in out:
            problems.append(f"wasm.d.ts: {name} is declared twice")
        out[("", name)] = ("fn", kinds, returns)
    return out, problems


def label(key):
    cls, name = key
    return f"{cls}.{name}" if cls else name


def compatible(rust, ts):
    return "any" in (rust, ts) or rust == ts


def main():
    rust, problems = rust_exports()
    dts, more = dts_exports()
    problems += more
    for key in sorted(set(rust) | set(dts)):
        if key in GLUE or key[1] in GLUE_METHODS and key[0]:
            continue
        if key not in dts:
            problems.append(f"{label(key)} is exported by crates/web but not declared in wasm.d.ts")
            continue
        if key not in rust:
            problems.append(f"{label(key)} is declared in wasm.d.ts but crates/web exports no such thing")
            continue
        (r_shape, r_params, r_ret), (t_shape, t_params, t_ret) = rust[key], dts[key]
        if r_shape != t_shape:
            problems.append(f"{label(key)}: a {r_shape} in Rust, a {t_shape} in wasm.d.ts")
            continue
        if len(r_params) != len(t_params):
            problems.append(f"{label(key)}: takes {len(r_params)} parameters in Rust, {len(t_params)} in wasm.d.ts")
            continue
        for i, ((rk, ro), (tk, to)) in enumerate(zip(r_params, t_params), 1):
            if not compatible(rk, tk):
                problems.append(f"{label(key)}: parameter {i} is a {rk} in Rust, a {tk} in wasm.d.ts")
            if to and not ro:
                problems.append(f"{label(key)}: parameter {i} may be left out in wasm.d.ts, but Rust requires it")
        if r_ret[0] == "promise" or t_ret[0] == "promise":
            if r_ret[0] != t_ret[0]:
                problems.append(f"{label(key)}: answers a {r_ret[0]} in Rust, a {t_ret[0]} in wasm.d.ts")
            elif not compatible(r_ret[1] or "any", t_ret[1] or "any"):
                problems.append(f"{label(key)}: its promise holds a {r_ret[1]} in Rust, a {t_ret[1]} in wasm.d.ts")
        elif not compatible(r_ret[0], t_ret[0]):
            problems.append(f"{label(key)}: answers a {r_ret[0]} in Rust, a {t_ret[0]} in wasm.d.ts")
    for p in problems:
        print(f"wasm.d.ts and crates/web disagree: {p}", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
